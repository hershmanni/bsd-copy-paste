const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')

function read(relativePath) {
    return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

function createStorageArea(store, accessLevels) {
    return {
        async get(keys) {
            if (keys == null) return { ...store }
            if (typeof keys === 'string') {
                return Object.prototype.hasOwnProperty.call(store, keys) ? { [keys]: store[keys] } : {}
            }
            if (Array.isArray(keys)) {
                return Object.fromEntries(keys.filter((key) => Object.prototype.hasOwnProperty.call(store, key)).map((key) => [key, store[key]]))
            }
            return { ...store }
        },
        async set(values) {
            Object.assign(store, values)
        },
        async remove(keys) {
            ;(Array.isArray(keys) ? keys : [keys]).forEach((key) => delete store[key])
        },
        async setAccessLevel(options) {
            accessLevels.push(options.accessLevel)
        }
    }
}

function loadPrivateDataHarness({ local = {}, sync = {}, session = {} } = {}) {
    let accessLevels = []
    let chrome = {
        storage: {
            local: createStorageArea(local, accessLevels),
            sync: createStorageArea(sync, accessLevels),
            session: createStorageArea(session, accessLevels)
        }
    }
    let context = vm.createContext({ chrome, console, URL })
    vm.runInContext(read('scripts/private-data.js'), context, { filename: 'scripts/private-data.js' })
    return { api: context.BsdPrivateData, accessLevels, chrome, local, session, sync }
}

test('private repository purges legacy local data and restricts every storage area', async () => {
    let harness = loadPrivateDataHarness({
        local: {
            assignments: [{ id: 'legacy' }],
            submissions: [{ synergy_id: 'private-id' }],
            canvasCourses: [{ id: 'private-course' }],
            synergyColumnMappings: [{ col_index: '4' }]
        },
        session: {
            'bsd.private.v1.catalog': { courseIds: ['legacy-course'] },
            'bsdOpenSidePanelTab.7': 11,
            'unrelated.session.setting': true
        }
    })

    let generation = await harness.api.initialize()
    assert.equal(generation, 0)
    assert.deepEqual(harness.accessLevels, ['TRUSTED_CONTEXTS', 'TRUSTED_CONTEXTS', 'TRUSTED_CONTEXTS'])
    assert.equal(harness.local.assignments, undefined)
    assert.equal(harness.local.submissions, undefined)
    assert.equal(harness.local.canvasCourses, undefined)
    assert.deepEqual(harness.local.synergyColumnMappings, [{ col_index: '4' }])
    assert.equal(harness.api.KEY_PREFIX, 'gradeSync.private.v1.')
    assert.equal(harness.session['bsd.private.v1.catalog'], undefined)
    assert.equal(harness.session['bsdOpenSidePanelTab.7'], undefined)
    assert.equal(harness.session['unrelated.session.setting'], true)
    assert.equal(harness.session[harness.api.GENERATION_KEY], 0)
})

test('private repository stores course records only in session and rejects stale generations', async () => {
    let harness = loadPrivateDataHarness()
    let generation = await harness.api.initialize()
    await harness.api.saveCatalog({
        canvasBaseUrl: 'https://district.instructure.com',
        selectedCanvasCourseId: 'course-1',
        canvasCourses: [{ id: 'course-1', name: 'Synthetic Course' }]
    }, generation)
    let saved = await harness.api.saveCourse({
        courseId: 'course-1',
        assignments: [{ id: 'assignment-1', name: 'Synthetic Assignment' }],
        submissionsByAssignment: {
            'assignment-1': [{ synergy_id: 'synthetic-1', short_name: 'Example Student' }]
        },
        submissionSyncByAssignment: { 'assignment-1': 'v2|demo' },
        selectedCanvasCourseId: 'course-1',
        canvasBaseUrl: 'https://district.instructure.com'
    }, generation)
    assert.equal(saved.stored, true)

    let snapshot = await harness.api.loadSnapshot()
    assert.equal(snapshot.canvasBaseUrl, 'https://district.instructure.com')
    assert.equal(snapshot.canvasAssignmentsByCourse['course-1'][0].id, 'assignment-1')
    assert.equal(
        snapshot.submissionsByAssignmentByCourse['course-1']['assignment-1'][0].synergy_id,
        'synthetic-1'
    )
    assert.deepEqual(harness.local, {})

    let nextGeneration = await harness.api.clearPrivateData()
    assert.equal(nextGeneration, 1)
    await assert.rejects(
        harness.api.saveCatalog({ selectedCanvasCourseId: 'stale-course' }, generation),
        (error) => error && error.code === 'STALE_PRIVATE_DATA_GENERATION'
    )
    assert.equal(harness.session[harness.api.CATALOG_KEY], undefined)
})

test('private repository evicts inactive courses and never falls back to persistent storage', async () => {
    let harness = loadPrivateDataHarness()
    let generation = await harness.api.initialize()
    let save = (courseId) => harness.api.saveCourse({
        courseId,
        assignments: [{ id: `assignment-${courseId}` }],
        selectedCanvasCourseId: courseId,
        canvasBaseUrl: 'https://district.instructure.com'
    }, generation)

    await save('course-1')
    await save('course-2')

    let originalSet = harness.chrome.storage.session.set
    harness.chrome.storage.session.set = async (values) => {
        let courseThreeKey = harness.api.courseKey ? harness.api.courseKey('course-3') : `${harness.api.COURSE_KEY_PREFIX}course-3`
        let courseOneKey = `${harness.api.COURSE_KEY_PREFIX}course-1`
        if (Object.prototype.hasOwnProperty.call(values, courseThreeKey) && harness.session[courseOneKey]) {
            throw new Error('QUOTA_BYTES quota exceeded')
        }
        return originalSet(values)
    }

    let saved = await save('course-3')
    assert.equal(saved.stored, true)
    assert.deepEqual(Array.from(saved.evictedCourseIds), ['course-1'])
    assert.equal(harness.session[`${harness.api.COURSE_KEY_PREFIX}course-1`], undefined)
    assert.ok(harness.session[`${harness.api.COURSE_KEY_PREFIX}course-2`])
    assert.ok(harness.session[`${harness.api.COURSE_KEY_PREFIX}course-3`])
    assert.deepEqual(harness.local, {})

    harness.chrome.storage.session.set = async (values) => {
        if (Object.keys(values).some((key) => key === `${harness.api.COURSE_KEY_PREFIX}course-4`)) {
            throw new Error('QUOTA_BYTES quota exceeded')
        }
        return originalSet(values)
    }
    let memoryOnly = await save('course-4')
    assert.equal(memoryOnly.stored, false)
    assert.equal(memoryOnly.memoryOnly, true)
    assert.equal(harness.session[`${harness.api.COURSE_KEY_PREFIX}course-4`], undefined)
    assert.deepEqual(harness.local, {})
})

test('catalog writes that race with clearing are rejected and removed', async () => {
    let harness = loadPrivateDataHarness()
    let generation = await harness.api.initialize()
    let originalSet = harness.chrome.storage.session.set
    let raced = false
    harness.chrome.storage.session.set = async (values) => {
        await originalSet(values)
        if (!raced && Object.prototype.hasOwnProperty.call(values, harness.api.CATALOG_KEY)) {
            raced = true
            await originalSet({ [harness.api.GENERATION_KEY]: generation + 1 })
        }
    }

    await assert.rejects(
        harness.api.saveCatalog({ canvasCourses: [{ id: 'synthetic-course' }] }, generation),
        (error) => error && error.code === 'STALE_PRIVATE_DATA_GENERATION'
    )
    assert.equal(harness.session[harness.api.CATALOG_KEY], undefined)
})

test('Canvas tenant validation allows HTTPS subdomains and rejects lookalikes', () => {
    let source = read('scripts/sidepanel.js')
    let functionSource = source.match(/function parseCanvasUrl\(url\) \{[\s\S]*?\n\}\n\nasync function getActiveTab/)
    assert.ok(functionSource)
    let context = vm.createContext({ URL })
    vm.runInContext(functionSource[0].replace(/\n\nasync function getActiveTab[\s\S]*$/, ''), context)

    assert.equal(context.parseCanvasUrl('https://district.instructure.com/courses/1').origin, 'https://district.instructure.com')
    assert.equal(context.parseCanvasUrl('https://another.instructure.com/').origin, 'https://another.instructure.com')
    assert.equal(context.parseCanvasUrl('https://instructure.com/'), null)
    assert.equal(context.parseCanvasUrl('https://evilinstructure.com/'), null)
    assert.equal(context.parseCanvasUrl('http://district.instructure.com/'), null)
    assert.equal(context.parseCanvasUrl('https://user:secret@district.instructure.com/'), null)
    assert.equal(context.parseCanvasUrl('https://district.instructure.com:444/'), null)
})

test('extension wiring excludes legacy popup assets and persistent student caches', () => {
    let manifest = JSON.parse(read('manifest.json'))
    let sidepanel = read('scripts/sidepanel.js')
    let synergy = read('scripts/synergy.js')
    let background = read('scripts/background.js')
    let sidepanelHtml = read('sidepanel.html')
    let zipScript = read('get-zip.sh')

    assert.equal(manifest.version, '1.216')
    assert.equal(manifest.permissions.includes('unlimitedStorage'), false)
    assert.equal(manifest.action.default_popup, 'popup_info.html')
    assert.deepEqual(manifest.host_permissions.filter((value) => value.includes('instructure.com')), [
        'https://*.instructure.com/*'
    ])
    assert.ok(manifest.content_security_policy.extension_pages.includes('connect-src https://*.instructure.com'))

    ;['popup.html', 'scripts/popup.js', 'styles/popup.css', 'scripts/DataTables', 'images/old'].forEach((relativePath) => {
        assert.equal(fs.existsSync(path.join(root, relativePath)), false, `${relativePath} should be removed`)
    })
    ;[
        'images/loading-grass-wide.gif',
        'images/loading-grass-wipe.gif',
        'images/loading-send-receive-wide.gif',
        'images/loading-wavy-bar.gif'
    ].forEach((relativePath) => assert.equal(fs.existsSync(path.join(root, relativePath)), false))

    assert.ok(sidepanelHtml.includes('scripts/private-data.js'))
    assert.ok(sidepanelHtml.includes('id="bsd-clear-private-data"'))
    assert.ok(
        sidepanelHtml.indexOf('id="bsd-map-cards"') < sidepanelHtml.indexOf('id="bsd-clear-private-data"'),
        'private-data clear action should follow the mapping tiles'
    )
    assert.equal(synergy.includes('chrome.storage'), false)
    assert.equal(synergy.includes('popup.js'), false)
    assert.equal(background.includes("request.from == 'popup.js'"), false)
    let pasteRequestSource = sidepanel.slice(sidepanel.indexOf('async function requestSynergyPaste'), sidepanel.indexOf('function formatPasteResultSummary'))
    assert.equal(pasteRequestSource.includes('...mapping'), false)
    assert.equal(pasteRequestSource.includes('short_name'), false)
    assert.equal(pasteRequestSource.includes('canvas_id'), false)
    assert.ok(pasteRequestSource.includes('synergy_id:'))
    assert.equal(pasteRequestSource.includes('rubric_assessment'), false)
    assert.equal(pasteRequestSource.includes('settingsSnapshot:'), false)
    assert.ok(synergy.includes("sender.url === chrome.runtime.getURL('sidepanel.html')"))
    assert.ok(synergy.includes('updates.every(isValidPreparedUpdate)'))
    assert.equal(synergy.includes('normalizePasteSubmissions'), false)
    assert.ok(sidepanel.includes('operation: operation'))
    assert.ok(sidepanel.includes('target: {'))
    assert.ok(sidepanel.includes("cache: 'no-store'"))
    assert.ok(sidepanel.includes("redirect: 'error'"))
    assert.ok(sidepanel.includes("referrerPolicy: 'no-referrer'"))
    assert.ok(sidepanel.includes("hostname.endsWith('.instructure.com')"))
    assert.equal(sidepanel.includes('response.text()'), false)
    assert.equal(sidepanel.includes('full_object'), false)
    assert.equal(sidepanel.includes('posted_at'), false)
    assert.equal(sidepanel.includes('grading_per'), false)
    assert.ok(zipScript.includes('20260917-plan.md'))
    assert.ok(zipScript.includes('helpers/*'))
    assert.ok(zipScript.includes('dev-store/*'))
    assert.ok(zipScript.includes('*.zip'))
})

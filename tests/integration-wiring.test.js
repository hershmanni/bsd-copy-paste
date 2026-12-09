const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')

function read(relativePath) {
    return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

function assertOrder(text, first, second, context) {
    let firstIndex = text.indexOf(first)
    let secondIndex = text.indexOf(second)
    assert.notEqual(firstIndex, -1, `${first} missing from ${context}`)
    assert.notEqual(secondIndex, -1, `${second} missing from ${context}`)
    assert.ok(firstIndex < secondIndex, `${first} must load before ${second} in ${context}`)
}

function createChromeEvent() {
    let listeners = []
    return {
        listeners,
        hasListener(listener) {
            return listeners.includes(listener)
        },
        addListener(listener) {
            listeners.push(listener)
        }
    }
}

function selectStorageValues(store, keys) {
    if (typeof keys === 'string') {
        return Object.prototype.hasOwnProperty.call(store, keys) ? { [keys]: store[keys] } : {}
    }
    if (Array.isArray(keys)) {
        return Object.fromEntries(keys.filter((key) => Object.prototype.hasOwnProperty.call(store, key)).map((key) => [key, store[key]]))
    }
    if (keys && typeof keys === 'object') {
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback
        ]))
    }
    return { ...store }
}

function createStorageArea(store, writes = []) {
    return {
        async get(keys) {
            return selectStorageValues(store, keys)
        },
        async set(values) {
            Object.assign(store, values)
            writes.push({ ...values })
        },
        async clear() {
            Object.keys(store).forEach((key) => delete store[key])
        },
        async remove(keys) {
            let removals = Array.isArray(keys) ? keys : [keys]
            removals.forEach((key) => delete store[key])
        },
        async setAccessLevel(options) {
            assert.equal(options.accessLevel, 'TRUSTED_CONTEXTS')
        }
    }
}

async function flushAsyncWork() {
    for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve))
    }
}

function loadBackgroundHarness({ activeTabs = [], syncStore = {}, sessionStore = {}, localStore = {} } = {}) {
    let events = {
        runtimeMessage: createChromeEvent(),
        installed: createChromeEvent(),
        startup: createChromeEvent(),
        actionClicked: createChromeEvent(),
        tabActivated: createChromeEvent(),
        tabUpdated: createChromeEvent(),
        tabRemoved: createChromeEvent(),
        sidePanelOpened: createChromeEvent(),
        sidePanelClosed: createChromeEvent()
    }
    let calls = {
        opened: [],
        closed: [],
        panelOptions: [],
        popups: [],
        syncWrites: []
    }
    let tabsById = new Map(activeTabs.map((tab) => [tab.id, tab]))
    let gradebookChecks = new Map()
    let chrome = {
        runtime: {
            id: 'test-extension-id',
            lastError: null,
            onMessage: events.runtimeMessage,
            onInstalled: events.installed,
            onStartup: events.startup,
            getURL(pathname) {
                return `chrome-extension://test-extension-id/${pathname}`
            }
        },
        action: {
            onClicked: events.actionClicked,
            async setPopup(options) {
                calls.popups.push({ ...options })
            }
        },
        tabs: {
            onActivated: events.tabActivated,
            onUpdated: events.tabUpdated,
            onRemoved: events.tabRemoved,
            async query() {
                return activeTabs
            },
            async get(tabId) {
                if (!tabsById.has(tabId)) {
                    throw new Error('Tab not found')
                }
                return tabsById.get(tabId)
            },
            sendMessage(tabId, message, callback) {
                callback(gradebookChecks.get(tabId) || { ok: false, eligible: false })
            }
        },
        sidePanel: {
            onOpened: events.sidePanelOpened,
            onClosed: events.sidePanelClosed,
            async open(options) {
                calls.opened.push({ ...options })
            },
            async close(options) {
                calls.closed.push({ ...options })
            },
            async setOptions(options) {
                calls.panelOptions.push({ ...options })
            }
        },
        storage: {
            sync: createStorageArea(syncStore, calls.syncWrites),
            session: createStorageArea(sessionStore),
            local: createStorageArea(localStore),
            onChanged: createChromeEvent()
        },
        scripting: {
            async executeScript() {
                return []
            }
        }
    }
    let context = vm.createContext({
        chrome,
        console: { log() {}, warn() {} },
        importScripts() {},
        setTimeout,
        clearTimeout,
        URL,
        fetch,
        FormData
    })
    vm.runInContext(read('scripts/private-data.js'), context, { filename: 'scripts/private-data.js' })
    vm.runInContext(read('scripts/score-conversion.js'), context, { filename: 'scripts/score-conversion.js' })
    vm.runInContext(read('scripts/background.js'), context, { filename: 'scripts/background.js' })
    return { calls, chrome, context, events, gradebookChecks, localStore, sessionStore, syncStore, tabsById }
}

test('shared score conversion engine loads before every consumer', () => {
    let manifest = JSON.parse(read('manifest.json'))
    let synergyScripts = manifest.content_scripts[0].js
    assert.ok(synergyScripts.indexOf('scripts/score-conversion.js') < synergyScripts.indexOf('scripts/synergy.js'))

    assertOrder(read('sidepanel.html'), 'scripts/score-conversion.js', 'scripts/sidepanel.js', 'sidepanel.html')
    assertOrder(read('sidepanel.html'), 'scripts/private-data.js', 'scripts/sidepanel.js', 'sidepanel.html')
    assertOrder(read('options.html'), 'scripts/score-conversion.js', 'scripts/options.js', 'options.html')

    let injectionOrder = "'scripts/jquery-3.7.1.min.js', 'scripts/score-conversion.js', 'scripts/synergy.js'"

    let background = read('scripts/background.js')
    assert.match(background, /^importScripts\('private-data\.js', 'score-conversion\.js'\)/)
    assert.ok(background.includes(injectionOrder))
})

test('shared score conversion engine can be loaded repeatedly without replacing its API', () => {
    let source = read('scripts/score-conversion.js')
    let context = vm.createContext({})
    vm.runInContext(source, context)
    let firstApi = context.BsdScoreConversion
    vm.runInContext(source, context)
    assert.equal(context.BsdScoreConversion, firstApi)
})

test('side panel prepares minimal paste payloads and preview uses the same conversion pipeline', () => {
    let background = read('scripts/background.js')
    let synergy = read('scripts/synergy.js')
    let sidepanel = read('scripts/sidepanel.js')
    assert.ok(sidepanel.includes('BsdScoreConversion.preparePasteRows({'))
    assert.equal(synergy.includes('BsdScoreConversion.preparePasteRows({'), false)
    assert.equal(synergy.includes('request.settingsSnapshot'), false)
    assert.ok(sidepanel.includes('updates: updates'))
    assert.ok(synergy.includes('updates.every(isValidPreparedUpdate)'))
    assert.ok(sidepanel.includes('BsdScoreConversion.synergyScoreEntryMatches(currentValue, intendedValue)'))
    assert.equal((background.match(/tokens\.includes\('MI'\)/g) || []).length, 2)
})

test('Synergy injection treats the stored 0.49 plus Mi value as unchanged', async () => {
    let harness = loadBackgroundHarness()
    await flushAsyncWork()

    function makeCell(colIndex, scoreValue = '', commentValue = '') {
        let wrap = {
            click() {
                throw new Error('An unchanged value must not open the editor.')
            },
            querySelector() {
                return null
            }
        }
        return {
            getAttribute(name) {
                if (name === 'aria-colindex') return String(colIndex)
                if (name === 'aria-describedby') return `header-${colIndex}`
                return ''
            },
            querySelector(selector) {
                if (selector === 'div.asgn-cell-wrap') return wrap
                if (selector === '.asgn-cell .score') return scoreValue ? { textContent: scoreValue } : null
                if (selector === '.asgn-cell') return { textContent: scoreValue }
                if (selector === '.cell-flag.cmt-code') return commentValue ? { textContent: commentValue } : null
                return null
            }
        }
    }

    let scoreCell = makeCell('4', '0.49')
    let commentCell = makeCell('5', '', 'Mi')
    let cells = [scoreCell, commentCell]
    let row = {
        getAttribute(name) {
            return name === 'aria-rowindex' ? '1' : ''
        },
        querySelector(selector) {
            if (selector === 'td[aria-colindex]') return scoreCell
            if (selector === 'span.student-perm-id') return { textContent: 'synthetic-student' }
            let colMatch = selector.match(/^td\[aria-colindex="(\d+)"\]$/)
            return colMatch ? cells.find((cell) => cell.getAttribute('aria-colindex') === colMatch[1]) || null : null
        },
        querySelectorAll(selector) {
            return selector === 'td[aria-colindex]' ? cells : []
        }
    }
    let scoreTable = {
        querySelectorAll(selector) {
            return selector === 'tr[aria-rowindex]' ? [row] : []
        },
        querySelector(selector) {
            return selector === 'tr[aria-rowindex="1"]' ? row : null
        }
    }
    harness.context.document = {
        querySelector(selector) {
            return selector === '.dx-datagrid-rowsview table' ? scoreTable : null
        },
        querySelectorAll() {
            return []
        }
    }
    harness.context.window = { frames: [] }

    let single = vm.runInContext(
        "bg_syn_update('mi !ex', 'synthetic-student', '1', '4')",
        harness.context
    )
    assert.equal(single.updated, false)
    assert.equal(single.skipped_identical, true)

    let batch = vm.runInContext(
        "bg_syn_update_batch([{ score: 'mi !ex', synergy_id: 'synthetic-student', row: '1', col: '4' }])",
        harness.context
    )
    assert.equal(batch.updated_count, 0)
    assert.equal(batch.skipped_identical_count, 1)
    assert.equal(batch.failed_count, 0)
})

test('Synergy injection writes Mi to a blank standard even when the assignment Cmt is already Mi', async () => {
    let harness = loadBackgroundHarness()
    await flushAsyncWork()

    function installSyntheticGradebook() {
        let writes = []
        class SyntheticEvent {
            constructor(type, options) {
                this.type = type
                this.bubbles = Boolean(options && options.bubbles)
            }
        }
        let ownerDocument = { defaultView: { Event: SyntheticEvent } }

        function makeCell(colIndex, scoreValue = '', commentValue = '') {
            let input = {
                value: scoreValue,
                ownerDocument,
                dispatchEvent() {},
                blur() {
                    writes.push({ col: String(colIndex), value: this.value })
                }
            }
            let inputVisible = false
            let wrap = {
                click() {
                    inputVisible = true
                },
                querySelector(selector) {
                    return selector === 'input' && inputVisible ? input : null
                }
            }
            return {
                getAttribute(name) {
                    if (name === 'aria-colindex') return String(colIndex)
                    if (name === 'aria-describedby') return `header-${colIndex}`
                    return ''
                },
                querySelector(selector) {
                    if (selector === 'div.asgn-cell-wrap') return wrap
                    if (selector === '.asgn-cell .score') return scoreValue ? { textContent: scoreValue } : null
                    if (selector === '.asgn-cell') return { textContent: scoreValue }
                    if (selector === '.cell-flag.cmt-code') return commentValue ? { textContent: commentValue } : null
                    return null
                }
            }
        }

        let scoreCell = makeCell('4')
        let commentCell = makeCell('5', '', 'Mi')
        let cells = [scoreCell, commentCell]
        let row = {
            getAttribute(name) {
                return name === 'aria-rowindex' ? '1' : ''
            },
            querySelector(selector) {
                if (selector === 'td[aria-colindex]') return scoreCell
                if (selector === 'span.student-perm-id') return { textContent: 'synthetic-student' }
                let colMatch = selector.match(/^td\[aria-colindex="(\d+)"\]$/)
                return colMatch ? cells.find((cell) => cell.getAttribute('aria-colindex') === colMatch[1]) || null : null
            },
            querySelectorAll(selector) {
                return selector === 'td[aria-colindex]' ? cells : []
            }
        }
        let scoreTable = {
            querySelectorAll(selector) {
                return selector === 'tr[aria-rowindex]' ? [row] : []
            },
            querySelector(selector) {
                return selector === 'tr[aria-rowindex="1"]' ? row : null
            }
        }
        harness.context.document = {
            querySelector(selector) {
                return selector === '.dx-datagrid-rowsview table' ? scoreTable : null
            },
            querySelectorAll() {
                return []
            }
        }
        harness.context.window = { frames: [] }
        return writes
    }

    let singleWrites = installSyntheticGradebook()
    let preview = vm.runInContext("bg_syn_get_score_table_preview(['4'])", harness.context)
    assert.deepEqual(
        JSON.parse(JSON.stringify(preview.cellsByStudentId['synthetic-student']['4'])),
        { score: '', comment: 'Mi', excused: false }
    )

    let single = vm.runInContext(
        "bg_syn_update('mi !ex', 'synthetic-student', '1', '4')",
        harness.context
    )
    assert.equal(single.updated, true)
    assert.equal(single.skipped_identical, false)
    assert.deepEqual(singleWrites, [{ col: '4', value: 'mi !ex' }])

    let batchWrites = installSyntheticGradebook()
    let batch = vm.runInContext(
        "bg_syn_update_batch([{ score: 'mi !ex', synergy_id: 'synthetic-student', row: '1', col: '4' }])",
        harness.context
    )
    assert.equal(batch.updated_count, 1)
    assert.equal(batch.skipped_identical_count, 0)
    assert.equal(batch.failed_count, 0)
    assert.deepEqual(batchWrites, [{ col: '4', value: 'mi !ex' }])
})

test('Synergy injection clears companion Mi state and does not skip an excused assignment', async () => {
    let harness = loadBackgroundHarness()
    await flushAsyncWork()

    function installSyntheticGradebook(options = {}) {
        let writes = []
        class SyntheticEvent {
            constructor(type, options) {
                this.type = type
                this.bubbles = Boolean(options && options.bubbles)
            }
        }
        let ownerDocument = { defaultView: { Event: SyntheticEvent } }

        function makeCell(colIndex, scoreValue = '', commentValue = '', excused = false) {
            let input = {
                value: scoreValue,
                ownerDocument,
                dispatchEvent() {},
                blur() {
                    writes.push({ col: String(colIndex), value: this.value })
                }
            }
            let inputVisible = false
            let wrap = {
                click() {
                    inputVisible = true
                },
                querySelector(selector) {
                    return selector === 'input' && inputVisible ? input : null
                }
            }
            return {
                getAttribute(name) {
                    if (name === 'aria-colindex') return String(colIndex)
                    if (name === 'aria-describedby') return `header-${colIndex}`
                    return ''
                },
                querySelector(selector) {
                    if (selector === 'div.asgn-cell-wrap') return wrap
                    if (selector === '.asgn-cell .score') return scoreValue ? { textContent: scoreValue } : null
                    if (selector === '.asgn-cell') return { textContent: scoreValue }
                    if (selector === '.cell-flag.cmt-code') return commentValue ? { textContent: commentValue } : null
                    if (selector === '.cell-flag.excused') return excused ? { textContent: 'e' } : null
                    return null
                }
            }
        }

        function makeHeader(id, templateType, textContent) {
            return {
                textContent,
                getAttribute(name) {
                    if (name === 'id') return id
                    if (name === 'rowspan' || name === 'colspan') return '1'
                    if (name === 'aria-label') return `Column ${textContent}`
                    return ''
                },
                querySelector(selector) {
                    if (selector === '[data-options*="dxTemplate"]') {
                        return {
                            getAttribute(name) {
                                return name === 'data-options' ? `dxTemplate: { name: '${templateType}' }` : ''
                            }
                        }
                    }
                    return null
                }
            }
        }

        let scoreCell = makeCell('4', options.scoreValue == null ? '0.49' : options.scoreValue)
        let commentCell = makeCell('5', '', options.commentValue || '', Boolean(options.excused))
        let cells = [scoreCell, commentCell]
        let scoreHeader = makeHeader('header-4', 'standardsHeaderTemplate', 'Synthetic standard')
        let commentHeader = makeHeader('header-5', 'assignmentHeaderNoScoreEntryTemplate', 'Cmt')
        let bandHeader = makeHeader('band-header', '', 'Synthetic assignment')
        bandHeader.getAttribute = function (name) {
            if (name === 'rowspan') return '1'
            if (name === 'colspan') return '2'
            return ''
        }
        let headerRows = [
            {
                querySelectorAll(selector) {
                    return selector === 'td[role="columnheader"]' ? [bandHeader] : []
                }
            },
            {
                querySelectorAll(selector) {
                    return selector === 'td[role="columnheader"][id]' ? [scoreHeader, commentHeader] : []
                }
            }
        ]
        let row = {
            getAttribute(name) {
                return name === 'aria-rowindex' ? '1' : ''
            },
            querySelector(selector) {
                if (selector === 'td[aria-colindex]') return scoreCell
                if (selector === 'span.student-perm-id') return { textContent: 'synthetic-student' }
                let colMatch = selector.match(/^td\[aria-colindex="(\d+)"\]$/)
                return colMatch ? cells.find((cell) => cell.getAttribute('aria-colindex') === colMatch[1]) || null : null
            },
            querySelectorAll(selector) {
                return selector === 'td[aria-colindex]' ? cells : []
            }
        }
        let scoreTable = {
            querySelectorAll(selector) {
                return selector === 'tr[aria-rowindex]' ? [row] : []
            },
            querySelector(selector) {
                return selector === 'tr[aria-rowindex="1"]' ? row : null
            }
        }
        harness.context.document = {
            querySelector(selector) {
                return selector === '.dx-datagrid-rowsview table' ? scoreTable : null
            },
            querySelectorAll(selector) {
                if (selector === '.dx-datagrid-headers table tr') return headerRows
                if (selector === '.dx-datagrid-headers table td[role="columnheader"][id]') {
                    return [scoreHeader, commentHeader]
                }
                return []
            }
        }
        harness.context.window = { frames: [] }
        return writes
    }

    let singleWrites = installSyntheticGradebook()
    let single = vm.runInContext(
        "bg_syn_update('E ! !ex', 'synthetic-student', '1', '4')",
        harness.context
    )
    assert.equal(single.updated, true)
    assert.deepEqual(singleWrites, [
        { col: '5', value: '! !ex' },
        { col: '4', value: 'E ! !ex' }
    ])

    let batchWrites = installSyntheticGradebook()
    let batch = vm.runInContext(
        "bg_syn_update_batch([{ score: 'E ! !ex', synergy_id: 'synthetic-student', row: '1', col: '4' }])",
        harness.context
    )
    assert.equal(batch.updated_count, 1)
    assert.equal(batch.failed_count, 0)
    assert.deepEqual(batchWrites, [
        { col: '5', value: '! !ex' },
        { col: '4', value: 'E ! !ex' }
    ])

    let excusedWrites = installSyntheticGradebook({ scoreValue: 'E', excused: true })
    let preview = vm.runInContext("bg_syn_get_score_table_preview(['4'])", harness.context)
    assert.deepEqual(
        JSON.parse(JSON.stringify(preview.cellsByStudentId['synthetic-student']['4'])),
        { score: 'E', comment: '', excused: true }
    )

    let excusedBatch = vm.runInContext(
        "bg_syn_update_batch([{ score: 'E ! !ex', synergy_id: 'synthetic-student', row: '1', col: '4' }])",
        harness.context
    )
    assert.equal(excusedBatch.updated_count, 1)
    assert.equal(excusedBatch.skipped_identical_count, 0)
    assert.equal(excusedBatch.failed_count, 0)
    assert.deepEqual(excusedWrites, [{ col: '4', value: 'E ! !ex' }])
})

test('score table shows the prepared Synergy score for mapped students', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let sidepanelHtml = read('sidepanel.html')
    let sidepanelStyles = read('styles/sidepanel.css')

    assert.ok(sidepanel.includes("'Synergy Score'"))
    assert.ok(sidepanel.includes("'synergy_score'"))
    assert.ok(sidepanel.includes('getScoreTableSynergyScorePreview(submission)'))
    assert.ok(sidepanel.includes("pasteStatus: String(result.status || 'error')"))
    assert.ok(sidepanel.includes("pasteValue: result.status === 'paste'"))
    assert.ok(sidepanelHtml.includes('Canvas or Synergy score'))
    assert.ok(sidepanelStyles.includes('.bsd-score-table-synergy-score-error'))
})

test('score table modal moves focus out before becoming hidden', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let sidepanelHtml = read('sidepanel.html')
    let closeStart = sidepanel.indexOf('function closeScoreTableModal()')
    let closeEnd = sidepanel.indexOf('\nfunction addScoreTableSyntheticSubmissions', closeStart)
    let closeSource = sidepanel.slice(closeStart, closeEnd)

    assert.notEqual(closeStart, -1)
    assert.notEqual(closeEnd, -1)
    assertOrder(
        closeSource,
        'moveFocusOutsideScoreTableModal(modal.get(0), returnFocusEl)',
        "modal.attr('inert', '').addClass('bsd-hidden').attr('aria-hidden', 'true')",
        'score table modal close sequence'
    )
    assert.ok(sidepanel.includes("modal.removeAttr('inert').attr('aria-hidden', 'false').removeClass('bsd-hidden')"))
    assert.ok(sidepanel.includes("!modal.hasClass('bsd-hidden')"))
    assert.ok(sidepanel.includes("!modal.is('[inert]')"))
    assert.ok(sidepanelHtml.includes('id="bsd-score-table-modal" class="bsd-score-table-modal bsd-hidden" aria-hidden="true" inert'))
})

test('Assignment Helper reuses the score table with planned and comparable targets separated', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let sidepanelHtml = read('sidepanel.html')

    assert.equal(sidepanelHtml.split('id="bsd-score-table-modal"').length - 1, 1)
    assert.ok(sidepanelHtml.includes('id="bsd-copy-canvas-assignment-show-score-table"'))
    assertOrder(
        sidepanelHtml,
        'id="bsd-copy-canvas-assignment-meta"',
        'id="bsd-copy-canvas-assignment-show-score-table"',
        'Assignment Helper metadata actions'
    )
    assert.ok(sidepanel.includes('openScoreTableModalForAssignmentHelper('))
    assert.ok(sidepanel.includes('getScoreTableDisplayTargetsForHelper(assignment)'))
    assert.ok(sidepanel.includes('getAssignmentHelperSynergyComparison('))
    assert.ok(sidepanel.includes('displayTargets: displayTargets'))
    assert.ok(sidepanel.includes('comparisonTargets: comparison.targets'))
    assert.ok(sidepanel.includes("mode: 'no_assignment_match'"))
    assert.ok(sidepanel.includes('normalizeForMatch(assignmentName) === normalizedCanvasTitle'))
    assertOrder(
        sidepanel,
        'let context = await requestSynergyMapperContext(tab.id)',
        'comparison = getAssignmentHelperSynergyComparison(',
        'Assignment Helper live comparison'
    )
    assert.ok(sidepanel.includes("requireCompleteComparison: scoreTableState.contextMode === 'helper'"))
})

test('score table markup exposes semantic and textual comparison context', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let sidepanelHtml = read('sidepanel.html')

    assert.ok(sidepanelHtml.includes('<caption id="bsd-score-table-caption"'))
    assert.ok(sidepanel.includes('<th scope="col" aria-sort='))
    assert.ok(sidepanel.includes('Planned values are shown without changed/unchanged highlighting.'))
    assert.ok(sidepanel.includes("toggle.attr('aria-expanded'"))
    assert.ok(sidepanel.includes('returnFocusEl.focus()'))
})

test('mapper surfaces use one compact Settings entry point', () => {
    let sidepanelHtml = read('sidepanel.html')
    let synergy = read('scripts/synergy.js')
    let settingsHtml = read('options.html')

    assert.ok(sidepanelHtml.includes('aria-label="Settings"'))
    assert.ok(sidepanelHtml.includes('>⚙</span>'))
    assertOrder(sidepanelHtml, 'id="bsd-paste-all"', 'id="bsd-open-options"', 'mapper actions')
    assert.equal(sidepanelHtml.includes('bsd-round-up-from'), false)
    assert.equal(sidepanelHtml.includes('bsd-missing-pref'), false)
    assert.equal(synergy.includes('bsd-mapper-panel'), false)
    assert.ok(settingsHtml.includes('BSD Grade Sync Settings'))
    assert.ok(settingsHtml.includes('id="amount"'))
    assert.ok(settingsHtml.includes('id="missing"'))
    assert.ok(settingsHtml.includes('Score conversion rules'))
})

test('mapper tile rows share assignment columns and course loading keeps the full list', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let sidepanelStyles = read('styles/sidepanel.css')

    assert.match(
        sidepanelStyles,
        /\.bsd-card-assignment-meta-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 1fr\) auto;/s
    )
    assert.match(
        sidepanelStyles,
        /\.bsd-map-card\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 1fr\) auto;/s
    )
    assert.match(
        sidepanelStyles,
        /\.bsd-assignment-wrap,\s*\.bsd-standards-wrap\s*\{[^}]*grid-template-columns:\s*subgrid;/s
    )
    assert.match(
        sidepanelStyles,
        /\.bsd-map-row\s*\{[^}]*grid-template-columns:\s*subgrid;/s
    )
    assert.ok(sidepanel.includes('mapperState.canvasCourses = allCourses'))
    assert.ok(sidepanel.includes('BsdPrivateData.saveCatalog({ canvasCourses: allCourses }'))
    assert.ok(sidepanel.includes('mapperState.canvasCourses = (Array.isArray(privateSnapshot.canvasCourses)'))
    assert.ok(sidepanel.includes('BsdPrivateData.loadSnapshot()'))
    assert.equal(sidepanel.includes('courses = rosterMatchResult.courses'), false)
    assert.equal(sidepanel.includes('getCanvasCourseNameForId(selectedFromStoredMatch, courses)'), false)
    assert.ok(sidepanel.includes('showing all Canvas courses.'))
})

test('restoring a saved Canvas course continues loading the full course list', () => {
    let sidepanel = read('scripts/sidepanel.js')
    let start = sidepanel.indexOf('async function initializeCanvasSourceUi()')
    let end = sidepanel.indexOf('\nfunction wireBackgroundEvents()', start)
    let initializeCanvasSourceUi = sidepanel.slice(start, end)

    assert.ok(start >= 0)
    assert.ok(end > start)
    assert.ok(initializeCanvasSourceUi.includes('Loading all Canvas courses...'))
    assert.equal(initializeCanvasSourceUi.includes('Click "Load Courses" to change it.'), false)
    assert.equal(initializeCanvasSourceUi.includes('\n        return\n'), false)
    assert.equal(
        (initializeCanvasSourceUi.match(/await loadCanvasCourses\(false\)/g) || []).length,
        1
    )
})

test('Settings supports reordering rules and their individual thresholds', () => {
    let settingsScript = read('scripts/options.js')
    let settingsStyles = read('styles/options.css')
    assert.ok(settingsScript.includes("handle: '.rule-drag-handle'"))
    assert.ok(settingsScript.includes("button:not(.rule-drag-handle)"))
    assert.ok(settingsScript.includes("placeholder: 'rule-sort-placeholder'"))
    assert.ok(settingsScript.includes('refreshRuleOrderMetadata()'))
    assert.ok(settingsScript.includes('move-rule-up'))
    assert.ok(settingsScript.includes('move-rule-down'))
    assert.ok(settingsStyles.includes('.rule-drag-handle'))
    assert.ok(settingsStyles.includes('.rule-sort-placeholder'))
    assert.ok(settingsScript.includes("handle: '.band-drag-handle'"))
    assert.ok(settingsScript.includes("button:not(.band-drag-handle)"))
    assert.ok(settingsScript.includes("placeholder: 'band-sort-placeholder'"))
    assert.ok(settingsScript.includes('refreshBandOrderMetadata(list)'))
    assert.ok(settingsScript.includes("event.key !== 'ArrowUp' && event.key !== 'ArrowDown'"))
    assert.ok(settingsScript.includes('class="band-comparison"'))
    assert.ok(settingsScript.includes("? 'upperInclusive'"))
    assert.ok(settingsStyles.includes('.band-drag-handle'))
    assert.ok(settingsStyles.includes('.band-sort-placeholder'))
})

test('Settings autosaves valid changes and exposes only Comment or Skip for missing scores', () => {
    let settingsHtml = read('options.html')
    let settingsScript = read('scripts/options.js')
    let settingsStyles = read('styles/options.css')
    let background = read('scripts/background.js')

    assert.equal(settingsHtml.includes('id="save"'), false)
    assert.equal(settingsHtml.includes('value="score"'), false)
    assert.equal(settingsHtml.split('name="missing"').length - 1, 2)
    assert.ok(settingsHtml.includes('value="comment"'))
    assert.ok(settingsHtml.includes('value="skip"'))
    assert.ok(settingsHtml.includes('id="status" class="options-status" aria-live="polite"'))
    assert.ok(settingsHtml.includes('aria-describedby="explanation status"'))
    assert.ok(settingsHtml.includes('class="options-actions options-actions-floating"'))
    assertOrder(settingsHtml, 'class="options-actions options-actions-floating"', '<header>', 'Settings close action')
    assert.ok(settingsStyles.includes('position: fixed'))
    assert.ok(settingsStyles.includes('env(safe-area-inset-top)'))
    assert.ok(settingsStyles.includes('button:focus-visible'))

    assert.ok(settingsScript.includes('const autosaveDelayMs = 300'))
    assert.ok(settingsScript.includes('async function drainAutosaveQueue()'))
    assert.ok(settingsScript.includes('await chrome.storage.sync.set(saveRequest.payload)'))
    assert.ok(settingsScript.includes("setStatus('Saving settings…')"))
    assert.ok(settingsScript.includes("setStatus('Settings saved automatically.', 'success')"))
    assert.ok(settingsScript.includes("setStatus('Finish this change to save it.')"))
    assert.ok(settingsScript.includes("$('#preview-outcome, #preview-score').on('input', updateValidationAndPreview)"))
    assert.equal(settingsScript.includes('function saveOptions('), false)
    assert.equal(settingsScript.includes("$('#save')"), false)

    assert.ok(background.includes("if (items.missingPref === 'score')"))
    assert.ok(background.includes("await chrome.storage.sync.set({ missingPref: 'skip' })"))
})

test('Synergy eligibility monitor ignores transient gradebook DOM gaps', async () => {
    let now = 0
    let nextTimerId = 0
    let timers = []
    let observerCallbacks = []
    let messages = []
    let titleAvailable = true

    function setFakeTimeout(callback, delay = 0) {
        let timer = {
            id: ++nextTimerId,
            due: now + Math.max(0, Number(delay) || 0),
            callback
        }
        timers.push(timer)
        return timer.id
    }

    async function runNextTimer() {
        timers.sort((left, right) => left.due - right.due || left.id - right.id)
        let timer = timers.shift()
        assert.ok(timer, 'Expected a scheduled eligibility check.')
        now = timer.due
        await timer.callback()
        await Promise.resolve()
    }

    class SyntheticMutationObserver {
        constructor(callback) {
            this.callback = callback
            observerCallbacks.push(callback)
        }
        observe() {}
        disconnect() {}
    }

    class SyntheticDate extends Date {
        static now() {
            return now
        }
    }

    let documentElement = {}
    let document = {
        documentElement,
        body: {},
        querySelector(selector) {
            if (selector === 'div.PageTitle' && titleAvailable) {
                return { textContent: 'Grade Book', parentElement: documentElement }
            }
            return null
        },
        addEventListener() {}
    }
    let runtimeMessage = createChromeEvent()
    let context = vm.createContext({
        chrome: {
            runtime: {
                onMessage: runtimeMessage,
                async sendMessage(message) {
                    messages.push({ ...message })
                    return { ok: true }
                }
            }
        },
        console: { log() {}, warn() {} },
        Date: SyntheticDate,
        document,
        MutationObserver: SyntheticMutationObserver,
        setTimeout: setFakeTimeout,
        window: {
            location: { href: 'https://synergy.beaverton.k12.or.us/POV_TXP_MAIN.aspx' },
            frames: [],
            setTimeout: setFakeTimeout,
            addEventListener() {}
        }
    })

    vm.runInContext(read('scripts/synergy.js'), context, { filename: 'scripts/synergy.js' })
    await runNextTimer()
    assert.deepEqual(messages.map((message) => message.eligible), [true])

    titleAvailable = false
    observerCallbacks[0]()
    await runNextTimer()
    assert.deepEqual(messages.map((message) => message.eligible), [true])

    titleAvailable = true
    await runNextTimer()
    assert.deepEqual(messages.map((message) => message.eligible), [true])

    titleAvailable = false
    observerCallbacks[0]()
    await runNextTimer()
    await runNextTimer()
    assert.deepEqual(messages.map((message) => message.eligible), [true, false])
})

test('side panel lifecycle is tab-specific, restores across tab changes, and migrates legacy settings', async () => {
    let syncStore = { missingPref: 'score' }
    let harness = loadBackgroundHarness({ syncStore })
    await flushAsyncWork()

    assert.equal(syncStore.missingPref, 'skip')
    assert.deepEqual(harness.calls.syncWrites, [{ missingPref: 'skip' }])
    assert.equal(harness.events.actionClicked.listeners.length, 1)
    assert.equal(harness.events.tabActivated.listeners.length, 1)
    assert.equal(harness.events.sidePanelOpened.listeners.length, 1)

    await harness.events.sidePanelOpened.listeners[0]({ windowId: 7, tabId: 11 })
    assert.equal(harness.sessionStore['gradeSync.panel.open.7'], 11)

    let canvasTab = { id: 22, windowId: 7, url: 'https://example.instructure.com/courses/1' }
    harness.tabsById.set(canvasTab.id, canvasTab)
    await harness.events.tabActivated.listeners[0]({ windowId: 7, tabId: canvasTab.id })
    assert.equal(harness.calls.closed.some((options) => options.tabId === 11), false)
    assert.ok(harness.calls.panelOptions.some((options) => options.tabId === canvasTab.id && options.enabled === false))
    assert.ok(harness.calls.popups.some((options) => options.tabId === canvasTab.id && options.popup === 'popup_info.html'))
    assert.equal(harness.sessionStore['gradeSync.panel.open.7'], 11)

    let synergyTab = {
        id: 33,
        windowId: 7,
        url: 'https://synergy.beaverton.k12.or.us/POV_TXP_MAIN.aspx'
    }
    harness.tabsById.set(synergyTab.id, synergyTab)
    harness.gradebookChecks.set(synergyTab.id, { ok: true, eligible: true, reason: 'OK' })
    await harness.events.actionClicked.listeners[0](synergyTab)
    assert.ok(harness.calls.opened.some((options) => options.tabId === synergyTab.id))
    assert.ok(harness.calls.panelOptions.some((options) => (
        options.tabId === synergyTab.id && options.enabled === true && options.path === 'sidepanel.html'
    )))
    assert.ok(harness.calls.popups.some((options) => options.tabId === synergyTab.id && options.popup === ''))

    await harness.events.sidePanelOpened.listeners[0]({ windowId: 7, tabId: synergyTab.id })
    await harness.chrome.storage.session.set({
        'gradeSync.private.v1.catalog': { generation: 0, courseIds: ['synthetic-course'] }
    })
    let eligibilityResponse = await new Promise((resolve) => {
        let keepChannelOpen = harness.events.runtimeMessage.listeners[0]({
            from: 'synergy.js',
            to: 'background.js',
            title: 'gradebook_eligibility_changed',
            eligible: false
        }, { id: 'test-extension-id', tab: synergyTab }, resolve)
        assert.equal(keepChannelOpen, true)
    })
    assert.equal(eligibilityResponse.ok, true)
    assert.equal(Object.keys(eligibilityResponse).length, 1)
    assert.ok(harness.calls.closed.some((options) => options.tabId === synergyTab.id))
    assert.ok(harness.calls.panelOptions.some((options) => options.tabId === synergyTab.id && options.enabled === false))
    assert.equal(harness.sessionStore['gradeSync.panel.open.7'], synergyTab.id)
    assert.ok(harness.sessionStore['gradeSync.private.v1.catalog'])

    await harness.events.sidePanelClosed.listeners[0]({ windowId: 7, tabId: synergyTab.id })
    assert.equal(harness.sessionStore['gradeSync.panel.open.7'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.catalog'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.generation'], 1)

    let manifest = JSON.parse(read('manifest.json'))
    assert.equal(manifest.minimum_chrome_version, '141')
    assert.equal(Object.prototype.hasOwnProperty.call(manifest, 'side_panel'), false)

    let synergy = read('scripts/synergy.js')
    assert.ok(synergy.includes("docs[i].querySelector('div.PageTitle')"))
    assert.equal(synergy.includes("$(docs[i]).find('div.PageTitle')"), false)
    assert.ok(synergy.includes('new MutationObserver(scheduleEligibilityCheck)'))
    assert.ok(synergy.includes('const ineligibleStabilityMs = 1000'))
    assert.ok(synergy.includes("title: 'gradebook_eligibility_changed'"))
})

test('tester release metadata is checked again when the visible panel reopens', async () => {
    const onOpened = createChromeEvent()
    const statusClasses = new Set()
    const installed = {}
    const status = {
        classList: {
            add: value => statusClasses.add(value),
            remove: value => statusClasses.delete(value)
        }
    }
    const downloads = { hidden: true }
    const elements = {
        'bsd-installed-version': installed,
        'bsd-update-status': status,
        'bsd-tester-downloads': downloads
    }
    const document = {
        visibilityState: 'visible',
        getElementById: id => elements[id]
    }
    let finishInitialRequest
    const initialRequest = new Promise(resolve => { finishInitialRequest = resolve })
    let initialCheck
    let requests = 0
    let latest = '1.217'

    vm.runInNewContext(read('scripts/release-check.js'), {
        chrome: {
            runtime: { getManifest: () => ({ version: '1.217' }) },
            sidePanel: { onOpened },
            tabs: { query: async () => [{ windowId: 7, id: 11 }] }
        },
        document,
        AbortSignal,
        setTimeout(callback) {
            initialCheck = callback
            return 1
        },
        clearTimeout() {
            initialCheck = null
        },
        async fetch() {
            requests += 1
            if (requests === 1) {
                await initialRequest
            }
            return {
                ok: latest !== null,
                json: async () => ({ version: latest, modifiedTime: '2026-12-09T20:00:00Z' })
            }
        }
    })

    const [open] = onOpened.listeners
    assert.equal(installed.textContent, '1.217')
    assert.equal(typeof initialCheck, 'function')
    const firstOpen = open({ windowId: 7, tabId: 11 })
    await flushAsyncWork()
    assert.equal(initialCheck, null)
    await open({ windowId: 7, tabId: 11 })
    assert.equal(requests, 1)
    finishInitialRequest()
    await firstOpen
    assert.match(status.textContent, /^Up to date\./)
    assert.equal(downloads.hidden, true)

    latest = '1.218'
    await open({ windowId: 8, tabId: 11 })
    await open({ windowId: 7, tabId: 12 })
    document.visibilityState = 'hidden'
    await open({ windowId: 7, tabId: 11 })
    assert.equal(requests, 1)
    document.visibilityState = 'visible'

    await open({ windowId: 7, tabId: 11 })
    assert.equal(requests, 2)
    assert.match(status.textContent, /^Update available\. Latest tester version 1\.218\./)
    assert.equal(downloads.hidden, false)

    latest = null
    await open({ windowId: 7, tabId: 11 })
    assert.equal(downloads.hidden, true)
    assert.equal(statusClasses.has('bsd-update-error'), true)

    latest = '1.217'
    await open({ windowId: 7 })
    assert.match(status.textContent, /^Up to date\./)
    assert.equal(statusClasses.has('bsd-update-error'), false)
})

test('legacy behavior-target conversion identifiers are absent from executable sources', () => {
    let obsoleteTargetMarker = ['B', 'L', 'T'].join('')
    let obsoleteConverterName = ['use', 'cgr'].join('_')
    let executable = [
        'scripts/background.js',
        'scripts/options.js',
        'scripts/private-data.js',
        'scripts/sidepanel.js',
        'scripts/synergy.js',
        'scripts/score-conversion.js'
    ].map(read).join('\n')

    assert.equal(executable.includes(obsoleteTargetMarker), false)
    assert.equal(executable.includes(obsoleteConverterName), false)
    assert.equal(executable.includes('N !ex" or "R !ex'), false)
})

test('clearing private session data preserves mappings and synchronized settings', async () => {
    let localStore = {}
    let harness = loadBackgroundHarness({
        syncStore: { roundUpFrom: 0.5, missingPref: 'skip' },
        localStore
    })
    await flushAsyncWork()
    await harness.chrome.storage.local.set({
        assignments: [{ id: 'demo-assignment' }],
        submissions: [],
        synergyColumnMappings: [{ col_index: '4' }]
    })
    await harness.chrome.storage.session.set({
        'gradeSync.private.v1.catalog': { generation: 0, courseIds: ['123'] },
        'gradeSync.private.v1.course.123': { generation: 0, courseId: '123' },
        'gradeSync.panel.open.7': 11
    })
    assert.equal(harness.chrome.contextMenus, undefined)
    let response = await new Promise((resolve) => {
        let pending = harness.events.runtimeMessage.listeners[0]({
            from: 'sidepanel.js', to: 'background.js', title: 'clear_private_session_data'
        }, {
            id: 'test-extension-id',
            url: 'chrome-extension://test-extension-id/sidepanel.html'
        }, resolve)
        assert.equal(pending, true)
    })
    assert.equal(response.ok, true)
    assert.equal(response.generation, 1)
    assert.equal(localStore.assignments, undefined)
    assert.equal(localStore.submissions, undefined)
    assert.deepEqual(localStore.synergyColumnMappings, [{ col_index: '4' }])
    assert.equal(harness.sessionStore['gradeSync.private.v1.catalog'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.course.123'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.generation'], 1)
    assert.equal(harness.sessionStore['gradeSync.panel.open.7'], 11)
    assert.equal(harness.syncStore.roundUpFrom, 0.5)
    assert.equal(harness.syncStore.missingPref, 'skip')
})

test('private-data clearing rejects messages that are not from the side panel', async () => {
    let harness = loadBackgroundHarness()
    await flushAsyncWork()
    await harness.chrome.storage.session.set({
        'gradeSync.private.v1.catalog': { generation: 0, courseIds: ['synthetic-course'] }
    })

    let response = await new Promise((resolve) => {
        let pending = harness.events.runtimeMessage.listeners[0]({
            from: 'sidepanel.js', to: 'background.js', title: 'clear_private_session_data'
        }, {
            id: 'different-extension-id',
            url: 'chrome-extension://different-extension-id/sidepanel.html'
        }, resolve)
        assert.equal(pending, false)
    })
    assert.equal(response.ok, false)
    assert.ok(harness.sessionStore['gradeSync.private.v1.catalog'])
})

test('private cache clears only after the final side panel closes', async () => {
    let harness = loadBackgroundHarness()
    await flushAsyncWork()
    await harness.events.sidePanelOpened.listeners[0]({ windowId: 7, tabId: 11 })
    await harness.events.sidePanelOpened.listeners[0]({ windowId: 8, tabId: 22 })
    await harness.chrome.storage.session.set({
        'gradeSync.private.v1.catalog': { generation: 0, courseIds: ['synthetic-course'] },
        'gradeSync.private.v1.course.synthetic-course': { generation: 0, courseId: 'synthetic-course' }
    })

    await harness.events.sidePanelClosed.listeners[0]({ windowId: 7, tabId: 11 })
    assert.ok(harness.sessionStore['gradeSync.private.v1.catalog'])
    assert.equal(harness.sessionStore['gradeSync.panel.open.8'], 22)

    await harness.events.sidePanelClosed.listeners[0]({ windowId: 8, tabId: 22 })
    assert.equal(harness.sessionStore['gradeSync.private.v1.catalog'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.course.synthetic-course'], undefined)
    assert.equal(harness.sessionStore['gradeSync.private.v1.generation'], 1)
})

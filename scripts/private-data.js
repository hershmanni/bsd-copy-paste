;(function (global) {
    'use strict'

    const VERSION = 1
    const KEY_PREFIX = 'gradeSync.private.v1.'
    const CATALOG_KEY = `${KEY_PREFIX}catalog`
    const GENERATION_KEY = `${KEY_PREFIX}generation`
    const COURSE_KEY_PREFIX = `${KEY_PREFIX}course.`
    const LEGACY_PRIVATE_KEYS = Object.freeze([
        'assignments',
        'submissions',
        'submissionsByAssignment',
        'canvasCourses',
        'canvasAssignmentsByCourse',
        'submissionsByAssignmentByCourse',
        'canvasSubmissionSyncByCourse',
        'canvasBaseUrl',
        'canvasCourseId'
    ])
    const LEGACY_SESSION_PREFIXES = Object.freeze([
        'bsd.private.v1.',
        'bsdOpenSidePanelTab.'
    ])

    function asObject(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }

    function asString(value) {
        return String(value == null ? '' : value)
    }

    function courseKey(courseId) {
        return `${COURSE_KEY_PREFIX}${encodeURIComponent(asString(courseId))}`
    }

    function isQuotaError(error) {
        let message = asString(error && error.message ? error.message : error).toLowerCase()
        return message.includes('quota') || message.includes('quota_bytes') || message.includes('max write')
    }

    function staleGenerationError() {
        let error = new Error('Private session data was cleared while this operation was running.')
        error.code = 'STALE_PRIVATE_DATA_GENERATION'
        return error
    }

    async function configureTrustedAccess() {
        let areas = [chrome.storage.local, chrome.storage.sync, chrome.storage.session]
        for (let i = 0; i < areas.length; i++) {
            if (areas[i] && typeof areas[i].setAccessLevel === 'function') {
                await areas[i].setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
            }
        }
    }

    async function purgeLegacyLocalData() {
        await chrome.storage.local.remove(LEGACY_PRIVATE_KEYS)
    }

    async function purgeLegacySessionData() {
        let stored = await chrome.storage.session.get(null)
        let keys = Object.keys(stored).filter((key) => {
            return LEGACY_SESSION_PREFIXES.some((prefix) => key.startsWith(prefix))
        })
        if (keys.length > 0) {
            await chrome.storage.session.remove(keys)
        }
    }

    async function getGeneration() {
        let stored = await chrome.storage.session.get(GENERATION_KEY)
        let value = Number(stored[GENERATION_KEY])
        return Number.isSafeInteger(value) && value >= 0 ? value : 0
    }

    async function ensureGeneration() {
        let generation = await getGeneration()
        let stored = await chrome.storage.session.get(GENERATION_KEY)
        if (!Object.prototype.hasOwnProperty.call(stored, GENERATION_KEY)) {
            await chrome.storage.session.set({ [GENERATION_KEY]: generation })
        }
        return generation
    }

    function normalizeCatalog(value, generation) {
        let raw = asObject(value)
        let canvasCourses = Array.isArray(raw.canvasCourses) ? raw.canvasCourses : []
        let courseIds = Array.isArray(raw.courseIds) ? raw.courseIds.map(asString).filter(Boolean) : []
        let lru = Array.isArray(raw.lru) ? raw.lru.map(asString).filter((id) => courseIds.includes(id)) : []
        courseIds.forEach((id) => {
            if (!lru.includes(id)) {
                lru.push(id)
            }
        })
        return {
            version: VERSION,
            generation: generation,
            canvasBaseUrl: asString(raw.canvasBaseUrl),
            selectedCanvasCourseId: asString(raw.selectedCanvasCourseId),
            canvasCourses: canvasCourses,
            courseIds: courseIds,
            lru: lru
        }
    }

    async function readCatalog(generation = null) {
        let currentGeneration = generation == null ? await getGeneration() : generation
        let stored = await chrome.storage.session.get(CATALOG_KEY)
        let catalog = normalizeCatalog(stored[CATALOG_KEY], currentGeneration)
        if (Number(stored[CATALOG_KEY] && stored[CATALOG_KEY].generation) !== currentGeneration) {
            return normalizeCatalog({}, currentGeneration)
        }
        return catalog
    }

    async function assertGeneration(expectedGeneration) {
        let currentGeneration = await getGeneration()
        if (Number(expectedGeneration) !== currentGeneration) {
            throw staleGenerationError()
        }
        return currentGeneration
    }

    async function guardedSet(values, expectedGeneration) {
        await assertGeneration(expectedGeneration)
        await chrome.storage.session.set(values)
        await assertGeneration(expectedGeneration)
    }

    async function saveCatalog(patch, expectedGeneration) {
        let generation = await assertGeneration(expectedGeneration)
        let current = await readCatalog(generation)
        let next = normalizeCatalog({ ...current, ...asObject(patch) }, generation)
        try {
            await guardedSet({ [CATALOG_KEY]: next }, generation)
        } catch (error) {
            if (error && error.code === 'STALE_PRIVATE_DATA_GENERATION') {
                let stored = await chrome.storage.session.get(CATALOG_KEY)
                if (Number(stored[CATALOG_KEY] && stored[CATALOG_KEY].generation) === generation) {
                    await chrome.storage.session.remove(CATALOG_KEY)
                }
            }
            throw error
        }
        return next
    }

    async function removeCourseIfStale(courseId, expectedGeneration) {
        let key = courseKey(courseId)
        let stored = await chrome.storage.session.get(key)
        if (Number(stored[key] && stored[key].generation) === Number(expectedGeneration)) {
            await chrome.storage.session.remove(key)
        }
    }

    async function finishMemoryOnlySave(catalog, courseId, generation, evictedCourseIds) {
        await chrome.storage.session.remove(courseKey(courseId))
        catalog.courseIds = catalog.courseIds.filter((id) => id !== courseId)
        catalog.lru = catalog.lru.filter((id) => id !== courseId)
        try {
            await guardedSet({ [CATALOG_KEY]: normalizeCatalog(catalog, generation) }, generation)
        } catch (error) {
            if (error && error.code === 'STALE_PRIVATE_DATA_GENERATION') {
                let stored = await chrome.storage.session.get(CATALOG_KEY)
                if (Number(stored[CATALOG_KEY] && stored[CATALOG_KEY].generation) === generation) {
                    await chrome.storage.session.remove(CATALOG_KEY)
                }
                throw error
            }
            if (!isQuotaError(error)) {
                throw error
            }
            await chrome.storage.session.remove(CATALOG_KEY)
        }
        return { stored: false, memoryOnly: true, evictedCourseIds: evictedCourseIds }
    }

    async function saveCourse(record, expectedGeneration) {
        let generation = await assertGeneration(expectedGeneration)
        let courseId = asString(record && record.courseId)
        if (!courseId) {
            throw new Error('A Canvas course ID is required to cache private data.')
        }

        let key = courseKey(courseId)
        let courseRecord = {
            version: VERSION,
            generation: generation,
            courseId: courseId,
            assignments: Array.isArray(record.assignments) ? record.assignments : [],
            submissionsByAssignment: asObject(record.submissionsByAssignment),
            submissionSyncByAssignment: asObject(record.submissionSyncByAssignment),
            lastAccessed: Date.now()
        }
        let catalog = await readCatalog(generation)
        let activeCourseId = asString(record.selectedCanvasCourseId || courseId)
        let evictionOrder = catalog.lru.filter((id) => id !== courseId && id !== activeCourseId).reverse()
        let evictedCourseIds = []

        while (true) {
            try {
                await guardedSet({ [key]: courseRecord }, generation)
                break
            } catch (error) {
                if (error && error.code === 'STALE_PRIVATE_DATA_GENERATION') {
                    await removeCourseIfStale(courseId, generation)
                    throw error
                }
                if (!isQuotaError(error) || evictionOrder.length === 0) {
                    if (isQuotaError(error)) {
                        return await finishMemoryOnlySave(catalog, courseId, generation, evictedCourseIds)
                    }
                    throw error
                }
                let evictedCourseId = evictionOrder.shift()
                await chrome.storage.session.remove(courseKey(evictedCourseId))
                catalog.courseIds = catalog.courseIds.filter((id) => id !== evictedCourseId)
                catalog.lru = catalog.lru.filter((id) => id !== evictedCourseId)
                evictedCourseIds.push(evictedCourseId)
            }
        }

        catalog.courseIds = catalog.courseIds.filter((id) => id !== courseId)
        catalog.courseIds.push(courseId)
        catalog.lru = catalog.lru.filter((id) => id !== courseId)
        catalog.lru.unshift(courseId)
        catalog.selectedCanvasCourseId = activeCourseId
        catalog.canvasBaseUrl = asString(record.canvasBaseUrl || catalog.canvasBaseUrl)
        try {
            await guardedSet({ [CATALOG_KEY]: normalizeCatalog(catalog, generation) }, generation)
        } catch (error) {
            if (error && error.code === 'STALE_PRIVATE_DATA_GENERATION') {
                await removeCourseIfStale(courseId, generation)
                throw error
            }
            if (isQuotaError(error)) {
                return await finishMemoryOnlySave(catalog, courseId, generation, evictedCourseIds)
            }
            throw error
        }
        return { stored: true, memoryOnly: false, evictedCourseIds: evictedCourseIds }
    }

    async function loadSnapshot() {
        let generation = await getGeneration()
        let catalog = await readCatalog(generation)
        let keys = catalog.courseIds.map(courseKey)
        let stored = keys.length > 0 ? await chrome.storage.session.get(keys) : {}
        let canvasAssignmentsByCourse = {}
        let submissionsByAssignmentByCourse = {}
        let canvasSubmissionSyncByCourse = {}

        catalog.courseIds.forEach((courseId) => {
            let record = asObject(stored[courseKey(courseId)])
            if (Number(record.generation) !== generation || asString(record.courseId) !== courseId) {
                return
            }
            canvasAssignmentsByCourse[courseId] = Array.isArray(record.assignments) ? record.assignments : []
            submissionsByAssignmentByCourse[courseId] = asObject(record.submissionsByAssignment)
            canvasSubmissionSyncByCourse[courseId] = asObject(record.submissionSyncByAssignment)
        })

        return {
            generation: generation,
            canvasBaseUrl: catalog.canvasBaseUrl,
            selectedCanvasCourseId: catalog.selectedCanvasCourseId,
            canvasCourses: catalog.canvasCourses,
            canvasAssignmentsByCourse: canvasAssignmentsByCourse,
            submissionsByAssignmentByCourse: submissionsByAssignmentByCourse,
            canvasSubmissionSyncByCourse: canvasSubmissionSyncByCourse
        }
    }

    async function clearPrivateData() {
        let currentGeneration = await getGeneration()
        let nextGeneration = currentGeneration + 1
        await chrome.storage.session.set({ [GENERATION_KEY]: nextGeneration })
        let allSessionData = await chrome.storage.session.get(null)
        let privateKeys = Object.keys(allSessionData).filter((key) => key.startsWith(KEY_PREFIX) && key !== GENERATION_KEY)
        if (privateKeys.length > 0) {
            await chrome.storage.session.remove(privateKeys)
        }
        await purgeLegacyLocalData()
        return nextGeneration
    }

    async function initialize() {
        await configureTrustedAccess()
        await purgeLegacyLocalData()
        await purgeLegacySessionData()
        return await ensureGeneration()
    }

    global.BsdPrivateData = Object.freeze({
        VERSION,
        KEY_PREFIX,
        CATALOG_KEY,
        GENERATION_KEY,
        COURSE_KEY_PREFIX,
        LEGACY_PRIVATE_KEYS,
        LEGACY_SESSION_PREFIXES,
        configureTrustedAccess,
        purgeLegacyLocalData,
        purgeLegacySessionData,
        getGeneration,
        initialize,
        readCatalog,
        saveCatalog,
        saveCourse,
        loadSnapshot,
        clearPrivateData,
        isQuotaError
    })
})(globalThis)

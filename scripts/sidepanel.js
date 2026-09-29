const mapperStorageKey = 'synergyColumnMappings'
const mapperMappingsByPairStorageKey = 'synergyColumnMappingsByPair'
const manualAlignmentsByPairStorageKey = 'manualAlignmentsByPair'
const pasteAllExclusionsByPairStorageKey = 'pasteAllExclusionsByPair'
const synergyCanvasMatchStorageKey = 'synergyCanvasCourseMatches'
const mapperSortMethodStorageKey = 'mapperSortMethod'
const defaultMapperSortMethod = 'canvas_recent_desc'
const canvasSubmissionsFetchConcurrency = 6
const canvasAssignmentsFetchConcurrency = 4
const canvasCourseRosterMatchConcurrency = 6
const assignmentMatchThreshold = 0.45
const altMatchThreshold = 0.55
const canvasSubmissionSyncTokenVersion = 'v2'

let mapperState = {
    activeTabId: null,
    activeTabUrl: '',
    synergyStudentIds: [],
    synergyCourseDisplay: '',
    synergyCourseKey: '',
    synergyCanvasCourseMatches: {},
    canvasBaseUrl: '',
    selectedCanvasCourseId: '',
    copiedCanvasAssignmentId: '',
    assignmentHelperExpanded: false,
    canvasCourseFilter: '',
    canvasIncludeConcludedCourses: false,
    canvasCourses: [],
    canvasAssignmentsByCourse: {},
    submissionsByAssignmentByCourse: {},
    canvasSubmissionSyncByCourse: {},
    canvasStudentsByCourse: {},
    privacyGeneration: 0,
    canvasAuthRequired: false,
    viewMode: 'view_by_assignment',
    columns: [],
    assignments: [],
    submissionsByAssignment: {},
    scoreConversionConfig: BsdScoreConversion.getDefaultConfig(),
    settingsSnapshot: BsdScoreConversion.createSettingsSnapshot({}, { configPresent: false }).snapshot,
    settingsFingerprint: '',
    settingsError: '',
    sortMethod: defaultMapperSortMethod,
    mappings: [],
    mappingsByPair: {},
    manualAlignmentsByPair: {},
    pasteAllExclusionsByPair: {}
}

let mappingCardCounter = 0
let mappingRowCounter = 0
let suppressNextMappingsRefresh = false
let suppressLocalRefreshEvents = false
let refreshInFlight = false
let canvasFetchInFlight = false
let refreshActionInFlight = false
let canvasFetchController = null
let canvasFetchGeneration = 0
let clipboardCopyWarningShown = false
let clipboardCopyTooltipHideTimer = null
let pasteAllToastHideTimer = null
let canvasCacheTrimmedForQuota = false
let transferOperationCounter = 0
let canvasFetchProgressState = {
    total: 0,
    fetched: 0,
    active: 0
}
let scoreTableState = {
    contextMode: 'mapper',
    assignmentId: '',
    sourceSubmissionCount: 0,
    submissions: [],
    rubrics: [],
    displayTargets: [],
    comparisonTargets: [],
    comparisonMode: 'none',
    comparisonMessage: '',
    compareByStudentId: {},
    previewStatus: 'idle',
    previewSummary: null,
    previewError: '',
    subtitleBase: '',
    synergyOrderMap: {},
    sortKey: 'synergy_order',
    sortDirection: 'asc',
    previewRequestId: 0,
    settingsFingerprint: '',
    returnFocusEl: null
}

function setMapperStatus(text, isError = false) {
    $('#bsd-mapper-status')
        .css('color', isError ? '#f9b1b1' : '#b4f7fe')
        .text(text)
}

function setPasteAllActivity(active, text = 'Pasting...') {
    let activity = $('#bsd-paste-all-activity')
    let activityText = $('#bsd-paste-all-activity-text')

    if (activityText.length > 0) {
        activityText.text(String(text || 'Pasting...'))
    }

    if (active) {
        activity.removeClass('bsd-hidden')
        updatePasteAllButtonState()
        return
    }

    activity.addClass('bsd-hidden')
    updatePasteAllButtonState()
}

function setRefreshActivity(active, text = 'Refreshing...') {
    let activity = $('#bsd-refresh-activity')
    let activityText = $('#bsd-refresh-activity-text')

    refreshActionInFlight = Boolean(active)

    if (activityText.length > 0) {
        activityText.text(String(text || 'Refreshing...'))
    }

    if (active) {
        activity.removeClass('bsd-hidden')
        updateCanvasActionButtons()
        updateCopyCanvasAssignmentVisibility()
        return
    }

    activity.addClass('bsd-hidden')
    updateCanvasActionButtons()
    updateCopyCanvasAssignmentVisibility()
}

function showPasteAllToast(text, isError = false, durationMs = 2200) {
    let toast = $('#bsd-paste-all-toast')
    if (toast.length === 0) {
        return
    }

    if (pasteAllToastHideTimer) {
        window.clearTimeout(pasteAllToastHideTimer)
        pasteAllToastHideTimer = null
    }

    toast
        .text(String(text || '').trim())
        .toggleClass('bsd-error', Boolean(isError))
        .addClass('bsd-visible')

    pasteAllToastHideTimer = window.setTimeout(() => {
        toast.removeClass('bsd-visible')
        pasteAllToastHideTimer = null
    }, Math.max(600, Number(durationMs) || 2200))
}

function isSynergyUrl(url) {
    return Boolean(
        url &&
        (
            String(url).match(/^https\:\/\/synergy\.beaverton\.k12\.or\.us\//) ||
            String(url).match(/^https\:\/\/syntrn\.beaverton\.k12\.or\.us\//)
        )
    )
}

function isCanvasUrl(url) {
    return Boolean(parseCanvasUrl(url))
}

function parseCanvasUrl(url) {
    try {
        let parsed = new URL(String(url || ''))
        let hostname = String(parsed.hostname || '').toLowerCase()
        if (
            parsed.protocol !== 'https:' ||
            !hostname.endsWith('.instructure.com') ||
            hostname === 'instructure.com' ||
            parsed.username ||
            parsed.password ||
            (parsed.port && parsed.port !== '443')
        ) {
            return null
        }
        return parsed
    } catch (e) {
        return null
    }
}

async function getActiveTab() {
    let tabs = await chrome.tabs.query({ currentWindow: true, active: true })
    if (!tabs || tabs.length === 0) {
        return null
    }
    return tabs[0]
}

async function resolveSynergyTab() {
    let active = await getActiveTab()
    if (active && isSynergyUrl(active.url)) {
        return active
    }

    if (mapperState.activeTabId) {
        try {
            let previous = await chrome.tabs.get(mapperState.activeTabId)
            if (previous && isSynergyUrl(previous.url)) {
                return previous
            }
        } catch (e) {
            // tab no longer available
        }
    }

    return null
}

function sendMessageToTab(tabId, message) {
    return new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tabId, message, (response) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message))
                return
            }
            resolve(response)
        })
    })
}

async function requestSynergyMapperContext(tabId) {
    let response = await sendMessageToTab(tabId, {
        from: 'sidepanel.js',
        to: 'synergy.js',
        title: 'get_mapper_context'
    })

    if (!response || response.ok !== true) {
        let err = response && response.error ? response.error : 'Synergy mapper context is unavailable.'
        throw new Error(err)
    }

    return response
}

async function requestSynergyScoreTablePreview(tabId, colIndexes) {
    let response = await sendMessageToTab(tabId, {
        from: 'sidepanel.js',
        to: 'synergy.js',
        title: 'get_score_table_preview',
        colIndexes: Array.isArray(colIndexes) ? colIndexes : []
    })

    if (!response || response.ok !== true) {
        let err = response && response.error ? response.error : 'Synergy score preview is unavailable.'
        throw new Error(err)
    }

    return response.result || {}
}

function normalizeSynergyId(rawValue) {
    return String(rawValue || '').trim()
}

function normalizeSynergyCourseDisplay(value) {
    return String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
}

function extractSynergySectionCode(display) {
    let normalized = normalizeSynergyCourseDisplay(display)
    let match = normalized.match(/\bSEC:\s*([A-Za-z0-9._-]+)/i)
    return match && match[1] ? String(match[1]).toLowerCase() : ''
}

function buildSynergyCourseKeyFromDisplay(display) {
    let normalized = normalizeSynergyCourseDisplay(display)
    let sectionCode = extractSynergySectionCode(normalized)
    if (sectionCode) {
        return `sec:${sectionCode}`
    }

    let normalizedLower = normalized.toLowerCase()
    if (!normalizedLower) {
        return ''
    }

    // Strip grading-period suffix (often after "/") so the key remains stable.
    let beforeSlash = normalizedLower.split('/')[0].trim()
    if (beforeSlash) {
        return `focus:${beforeSlash}`
    }

    return `focus:${normalizedLower}`
}

function buildLegacySynergyCourseKeyFromDisplay(display) {
    let normalized = normalizeSynergyCourseDisplay(display).toLowerCase()
    if (!normalized) {
        return ''
    }
    return `focus:${normalized}`
}

function updateSynergyCourseContextFromResponse(context) {
    let display = normalizeSynergyCourseDisplay(context && context.focusDisplayString ? context.focusDisplayString : '')
    mapperState.synergyCourseDisplay = display
    mapperState.synergyCourseKey = buildSynergyCourseKeyFromDisplay(display)
}

function getStoredCanvasCourseMatchForCurrentSynergyCourse() {
    let key = mapperState.synergyCourseKey
    let display = mapperState.synergyCourseDisplay
    if (!key && !display) {
        return null
    }

    let matches = mapperState.synergyCanvasCourseMatches || {}
    let match = key ? matches[key] : null
    if (!match && display) {
        let legacyKey = buildLegacySynergyCourseKeyFromDisplay(display)
        if (legacyKey) {
            match = matches[legacyKey]
        }
    }
    if (!match && display) {
        let targetSection = extractSynergySectionCode(display)
        if (targetSection) {
            let candidates = Object.values(matches).filter((entry) => {
                if (!entry || !entry.canvasCourseId) {
                    return false
                }
                let section = extractSynergySectionCode(entry.synergyCourseDisplay || '')
                return section && section === targetSection
            })
            if (candidates.length > 0) {
                candidates.sort((a, b) => {
                    let aTime = Date.parse(a.updatedAt || '') || 0
                    let bTime = Date.parse(b.updatedAt || '') || 0
                    return bTime - aTime
                })
                match = candidates[0]
            }
        }
    }
    if (!match || !match.canvasCourseId) {
        return null
    }
    return match
}

function restoreConfiguredCanvasCourseFromState() {
    let storedMatch = getStoredCanvasCourseMatchForCurrentSynergyCourse()
    let courseId = String(storedMatch && storedMatch.canvasCourseId ? storedMatch.canvasCourseId : '')
    if (!courseId) {
        return null
    }

    let existingCourses = Array.isArray(mapperState.canvasCourses) ? mapperState.canvasCourses : []
    let existingCourse = existingCourses.find((course) => String(course && course.id ? course.id : '') === courseId)
    let course = existingCourse || {
        id: courseId,
        name: String(storedMatch.canvasCourseName || `Course ${courseId}`).trim(),
        term_name: ''
    }

    if (!existingCourse) {
        mapperState.canvasCourses = [course, ...existingCourses]
    }
    setActiveCourseDataFromCache(courseId)
    return course
}

function getCanvasCourseNameForId(courseId, courses = null) {
    let wanted = String(courseId || '')
    if (!wanted) {
        return ''
    }
    let list = Array.isArray(courses) ? courses : mapperState.canvasCourses
    let match = list.find((course) => String(course.id) === wanted)
    return match ? String(match && match.name ? match.name : '') : ''
}

async function persistCanvasCourseMatchForCurrentSynergyCourse(canvasCourseId, canvasCourseName = '') {
    let key = mapperState.synergyCourseKey
    if (!key) {
        return
    }

    let matches = { ...(mapperState.synergyCanvasCourseMatches || {}) }
    let normalizedCourseId = String(canvasCourseId || '')
    if (!normalizedCourseId) {
        delete matches[key]
    } else {
        let resolvedName = String(canvasCourseName || getCanvasCourseNameForId(normalizedCourseId) || '').trim()
        matches[key] = {
            synergyCourseDisplay: mapperState.synergyCourseDisplay,
            canvasCourseId: normalizedCourseId,
            canvasCourseName: resolvedName,
            updatedAt: new Date().toISOString()
        }
    }

    mapperState.synergyCanvasCourseMatches = matches
    await chrome.storage.local.set({
        [synergyCanvasMatchStorageKey]: matches
    })
}

function getSynergyCanvasPairKey(synergyCourseKey, canvasCourseId) {
    let synergyKey = String(synergyCourseKey || '').trim()
    let canvasKey = String(canvasCourseId || '').trim()
    if (!synergyKey || !canvasKey) {
        return ''
    }
    return `${synergyKey}::${canvasKey}`
}

function getActiveSynergyCanvasPairKey() {
    return getSynergyCanvasPairKey(mapperState.synergyCourseKey, mapperState.selectedCanvasCourseId)
}

function normalizeMappingRecord(mapping) {
    let safe = mapping || {}
    return {
        col_index: String(safe.col_index || ''),
        synergy_assignment: cleanSynergyAssignmentLabel(safe.synergy_assignment || ''),
        synergy_alt: String(safe.synergy_alt || ''),
        synergy_header_id: String(safe.synergy_header_id || ''),
        assignment_id: String(safe.assignment_id || ''),
        rubric_id: String(safe.rubric_id || '')
    }
}

function normalizeMappingsArray(mappings) {
    if (!Array.isArray(mappings)) {
        return []
    }
    return mappings.map((mapping) => normalizeMappingRecord(mapping))
}

function getStoredMappingsForPairKey(pairKey) {
    let key = String(pairKey || '')
    if (!key) {
        return []
    }
    let byPair = ensurePlainObject(mapperState.mappingsByPair)
    let stored = byPair[key]
    return normalizeMappingsArray(stored)
}

function setStoredMappingsForPairKey(pairKey, mappings) {
    let key = String(pairKey || '')
    if (!key) {
        return
    }
    let byPair = ensurePlainObject(mapperState.mappingsByPair)
    byPair[key] = normalizeMappingsArray(mappings)
    mapperState.mappingsByPair = byPair
}

function getManualSynergyAssignmentKey(synergyAssignment) {
    let normalized = normalizeForMatch(synergyAssignment)
    return normalized || ''
}

function getStableSynergyAltKey(synergyAlt, synergyHeaderId = '') {
    let headerId = String(synergyHeaderId || '').trim()
    let normalizedAlt = normalizeHeaderText(synergyAlt || '')
    if (!normalizedAlt) {
        return ''
    }

    if (!headerId && normalizedAlt.match(/^column\s+\d+$/i)) {
        return ''
    }

    return normalizeForMatch(normalizedAlt)
}

function getManualRowAlignmentKey(synergyAssignment, colIndex = '', synergyAlt = '', synergyHeaderId = '') {
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    if (!synergyKey) {
        return ''
    }

    let altKey = getStableSynergyAltKey(synergyAlt, synergyHeaderId)
    if (altKey) {
        return `${synergyKey}::alt:${altKey}`
    }

    let colKey = String(colIndex || '').trim()
    if (!colKey) {
        return ''
    }

    return `${synergyKey}::col:${colKey}`
}

function getLegacyManualRowAlignmentKey(synergyAssignment, colIndex = '') {
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    let colKey = String(colIndex || '').trim()
    if (!synergyKey || !colKey) {
        return ''
    }
    return `${synergyKey}::${colKey}`
}

function getEmptyManualAlignmentSet() {
    return {
        assignmentBySynergy: {},
        rowBySynergyCol: {}
    }
}

function normalizeManualAlignmentSet(rawSet) {
    let source = rawSet && typeof rawSet === 'object' ? rawSet : {}
    let normalized = getEmptyManualAlignmentSet()

    let assignmentBySynergy = ensurePlainObject(source.assignmentBySynergy)
    Object.keys(assignmentBySynergy).forEach((synergyKey) => {
        let normalizedKey = String(synergyKey || '').trim()
        let assignmentId = String(assignmentBySynergy[synergyKey] || '').trim()
        if (normalizedKey && assignmentId) {
            normalized.assignmentBySynergy[normalizedKey] = assignmentId
        }
    })

    let rowBySynergyCol = ensurePlainObject(source.rowBySynergyCol)
    Object.keys(rowBySynergyCol).forEach((rowKey) => {
        let row = rowBySynergyCol[rowKey]
        let normalizedRow = normalizeMappingRecord(row)
        let synergyKey = getManualSynergyAssignmentKey(normalizedRow.synergy_assignment)
        let colIndex = String(normalizedRow.col_index || '')
        let synergyAlt = String(normalizedRow.synergy_alt || '')
        let assignmentId = String(normalizedRow.assignment_id || '')
        let rubricId = String(normalizedRow.rubric_id || '')
        if (!synergyKey || !assignmentId || !rubricId) {
            return
        }
        let key = getManualRowAlignmentKey(
            normalizedRow.synergy_assignment,
            colIndex,
            synergyAlt,
            normalizedRow.synergy_header_id
        )
        if (!key) {
            // Backward compatibility for legacy key format keyed by col_index only.
            let legacyMatch = String(rowKey || '').match(/^(.*?)::(.+)$/)
            if (legacyMatch) {
                let legacySynergyKey = String(legacyMatch[1] || '').trim()
                let legacyColIndex = String(legacyMatch[2] || '').trim()
                let looksLegacyColIndex = Boolean(
                    legacyColIndex &&
                    !legacyColIndex.startsWith('alt:') &&
                    !legacyColIndex.startsWith('col:')
                )
                if (legacySynergyKey === synergyKey && looksLegacyColIndex) {
                    key = getManualRowAlignmentKey(normalizedRow.synergy_assignment, legacyColIndex, '')
                    if (!colIndex) {
                        colIndex = legacyColIndex
                    }
                }
            }
        }
        if (!key) {
            return
        }
        normalized.rowBySynergyCol[key] = {
            col_index: colIndex,
            synergy_assignment: normalizedRow.synergy_assignment,
            synergy_alt: synergyAlt,
            synergy_header_id: String(normalizedRow.synergy_header_id || ''),
            assignment_id: assignmentId,
            rubric_id: rubricId
        }
    })

    return normalized
}

function getStoredManualAlignmentsForPairKey(pairKey) {
    let key = String(pairKey || '')
    if (!key) {
        return getEmptyManualAlignmentSet()
    }
    let byPair = ensurePlainObject(mapperState.manualAlignmentsByPair)
    return normalizeManualAlignmentSet(byPair[key])
}

function setStoredManualAlignmentsForPairKey(pairKey, manualSet) {
    let key = String(pairKey || '')
    if (!key) {
        return
    }
    let byPair = ensurePlainObject(mapperState.manualAlignmentsByPair)
    byPair[key] = normalizeManualAlignmentSet(manualSet)
    mapperState.manualAlignmentsByPair = byPair
}

function normalizePasteAllExclusions(rawSet) {
    let source = ensurePlainObject(rawSet)
    let normalized = {}

    Object.keys(source).forEach((synergyKey) => {
        let normalizedKey = String(synergyKey || '').trim()
        if (normalizedKey && Boolean(source[synergyKey])) {
            normalized[normalizedKey] = true
        }
    })

    return normalized
}

function getStoredPasteAllExclusionsForPairKey(pairKey) {
    let key = String(pairKey || '')
    if (!key) {
        return {}
    }
    let byPair = ensurePlainObject(mapperState.pasteAllExclusionsByPair)
    return normalizePasteAllExclusions(byPair[key])
}

function setStoredPasteAllExclusionsForPairKey(pairKey, exclusions) {
    let key = String(pairKey || '')
    if (!key) {
        return
    }
    let byPair = ensurePlainObject(mapperState.pasteAllExclusionsByPair)
    byPair[key] = normalizePasteAllExclusions(exclusions)
    mapperState.pasteAllExclusionsByPair = byPair
}

function getPasteAllExclusionDataForCurrentPair() {
    return getStoredPasteAllExclusionsForPairKey(getActiveSynergyCanvasPairKey())
}

function persistPasteAllExclusionDataForCurrentPair(exclusions) {
    let pairKey = getActiveSynergyCanvasPairKey()
    if (!pairKey) {
        return
    }
    setStoredPasteAllExclusionsForPairKey(pairKey, exclusions)
    chrome.storage.local.set({
        [pasteAllExclusionsByPairStorageKey]: mapperState.pasteAllExclusionsByPair
    })
}

function setCardIncludedInPasteAllUi(card, included) {
    if (!card || card.length === 0) {
        return
    }

    let checkbox = card.find('.bsd-card-paste-all-toggle')
    if (checkbox.length === 0) {
        return
    }

    let hasSynergyAssignment = Boolean(getCardSynergyAssignment(card))
    let effectiveIncluded = hasSynergyAssignment ? Boolean(included) : true

    checkbox.prop('checked', effectiveIncluded)
    checkbox.prop('disabled', !hasSynergyAssignment)
    card.toggleClass('bsd-card-excluded-from-paste-all', hasSynergyAssignment && !effectiveIncluded)
}

function syncPasteAllPreferenceForSynergyAssignment(synergyAssignment) {
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    if (!synergyKey) {
        return
    }

    let exclusions = getPasteAllExclusionDataForCurrentPair()
    let included = !Boolean(exclusions[synergyKey])

    getMapperCards().each((_, cardEl) => {
        let card = $(cardEl)
        if (getManualSynergyAssignmentKey(getCardSynergyAssignment(card)) === synergyKey) {
            setCardIncludedInPasteAllUi(card, included)
        }
    })
}

function syncCardPasteAllPreferenceFromStorage(card) {
    let synergyAssignment = getCardSynergyAssignment(card)
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    if (!synergyKey) {
        setCardIncludedInPasteAllUi(card, true)
        return
    }
    syncPasteAllPreferenceForSynergyAssignment(synergyAssignment)
}

function rememberCardPasteAllPreference(card, included = null) {
    let checkbox = card.find('.bsd-card-paste-all-toggle')
    let synergyAssignment = getCardSynergyAssignment(card)
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    let resolvedIncluded = included == null ? Boolean(checkbox.prop('checked')) : Boolean(included)

    if (!synergyKey) {
        setCardIncludedInPasteAllUi(card, true)
        return
    }

    let exclusions = getPasteAllExclusionDataForCurrentPair()
    if (resolvedIncluded) {
        delete exclusions[synergyKey]
    } else {
        exclusions[synergyKey] = true
    }

    persistPasteAllExclusionDataForCurrentPair(exclusions)
    syncPasteAllPreferenceForSynergyAssignment(synergyAssignment)
}

function isCardIncludedInPasteAll(card) {
    let checkbox = card.find('.bsd-card-paste-all-toggle')
    if (checkbox.length === 0) {
        return true
    }
    return Boolean(checkbox.prop('checked'))
}

function getPasteAllRows() {
    let rows = []

    getMapperCards().each((_, cardEl) => {
        let card = $(cardEl)
        if (!isCardIncludedInPasteAll(card)) {
            return
        }

        getRowsForCard(card).each((__, rowEl) => {
            rows.push(rowEl)
        })
    })

    return $(rows)
}

function syncMappingsFromCurrentPair() {
    let pairKey = getActiveSynergyCanvasPairKey()
    if (!pairKey) {
        return
    }

    let pairMappings = getStoredMappingsForPairKey(pairKey)
    if (pairMappings.length > 0) {
        mapperState.mappings = pairMappings
        return
    }

    // One-time migration path for older global mapping storage.
    if (Array.isArray(mapperState.mappings) && mapperState.mappings.length > 0) {
        setStoredMappingsForPairKey(pairKey, mapperState.mappings)
        suppressNextMappingsRefresh = true
        chrome.storage.local.set({
            [mapperMappingsByPairStorageKey]: mapperState.mappingsByPair
        })
    }
}

function getSynergyStudentIdSet(ids) {
    let set = new Set()
    if (!Array.isArray(ids)) {
        return set
    }
    ids.forEach((id) => {
        let normalized = normalizeSynergyId(id)
        if (normalized) {
            set.add(normalized)
        }
    })
    return set
}

async function getSynergyStudentIdsForCourseFilter() {
    let tab = await resolveSynergyTab()
    if (!tab) {
        mapperState.synergyStudentIds = []
        return []
    }

    mapperState.activeTabId = tab.id
    mapperState.activeTabUrl = tab.url || ''

    let context = await requestSynergyMapperContext(tab.id)
    updateSynergyCourseContextFromResponse(context)
    let ids = Array.isArray(context.studentIds)
        ? context.studentIds.map((id) => normalizeSynergyId(id)).filter(Boolean)
        : []

    mapperState.synergyStudentIds = ids
    return ids
}

async function requestSynergyPaste(tabId, mapping) {
    if (!mapperState.settingsSnapshot) {
        throw new Error(`Score conversion settings are invalid: ${mapperState.settingsError || 'Open Settings and review the rules.'}`)
    }
    let operationGeneration = mapperState.privacyGeneration
    let currentGeneration = await BsdPrivateData.getGeneration()
    if (currentGeneration !== operationGeneration) {
        throw new Error('Private session data changed. Refresh before pasting.')
    }
    let expectedCourseKey = mapperState.synergyCourseKey
    let context = await requestSynergyMapperContext(tabId)
    let currentCourseDisplay = normalizeSynergyCourseDisplay(context.focusDisplayString)
    let currentCourseKey = buildSynergyCourseKeyFromDisplay(currentCourseDisplay)
    if (!expectedCourseKey || currentCourseKey !== expectedCourseKey) {
        throw new Error('The active Synergy course changed. Refresh mappings before pasting.')
    }
    let currentColumns = Array.isArray(context.columns) ? context.columns : []
    let currentColumn = currentColumns.find((column) => String(column.col_index || '') === String(mapping.col_index || ''))
    if (!currentColumn) {
        throw new Error('The mapped Synergy column is no longer visible. Refresh before pasting.')
    }
    let expectedHeaderId = String(mapping.synergy_header_id || '')
    if (expectedHeaderId && expectedHeaderId !== String(currentColumn.header_id || '')) {
        throw new Error('The mapped Synergy column changed. Refresh before pasting.')
    }
    let expectedAssignmentLabel = cleanSynergyAssignmentLabel(mapping.synergy_assignment || '')
    let currentAssignmentLabel = cleanSynergyAssignmentLabel(currentColumn.assignment_label || '')
    let expectedAltLabel = normalizeSynergyCourseDisplay(mapping.synergy_alt || '')
    let currentAltLabel = normalizeSynergyCourseDisplay(currentColumn.alt_label || '')
    if (
        (expectedAssignmentLabel && expectedAssignmentLabel !== currentAssignmentLabel) ||
        (expectedAltLabel && expectedAltLabel !== currentAltLabel)
    ) {
        throw new Error('The mapped Synergy column labels changed. Refresh before pasting.')
    }
    let assignment = getAssignmentById(mapperState.assignments, mapping.assignment_id)
    let rubric = assignment ? getRubrics(assignment).find((item) => String(item.id) === String(mapping.rubric_id)) : null
    if (!rubric) {
        throw new Error('Mapped Canvas target was not found. Refresh and try again.')
    }
    let settingsSnapshot = mapperState.settingsSnapshot
    let outcomeName = BsdScoreConversion.normalizeOutcomeName(rubric.alt_code)
    let submissions = compactSubmissionsForCache(
        mapperState.submissionsByAssignment[String(mapping.assignment_id)] || []
    )
    if (submissions.length === 0) {
        throw new Error('No fetched submissions for selected assignment.')
    }
    let visibleSynergyIds = Array.isArray(context.studentIds)
        ? context.studentIds.map((id) => normalizeSynergyId(id)).filter(Boolean)
        : []
    let prepared = BsdScoreConversion.preparePasteRows({
        visibleSynergyIds: visibleSynergyIds,
        submissions: submissions,
        rubricId: String(rubric.id || ''),
        outcomeName: outcomeName,
        snapshot: settingsSnapshot
    })
    if (!prepared.ok) {
        throw new Error(`Score conversion blocked: ${prepared.error}`)
    }
    currentGeneration = await BsdPrivateData.getGeneration()
    if (currentGeneration !== operationGeneration) {
        throw new Error('Private session data changed. Refresh before pasting.')
    }

    let summary = {
        target_total: prepared.summary.visibleStudents,
        matched: prepared.summary.paste,
        skipped: prepared.summary.skip + prepared.summary.error,
        skipped_target: prepared.summary.skip + prepared.summary.error,
        skipped_no_canvas_match: prepared.rows.filter((row) => row.result.status === 'skip' && row.synthesized).length,
        skipped_no_paste_value: prepared.rows.filter((row) => row.result.status === 'skip' && !row.synthesized).length,
        user_skipped: prepared.summary.skip,
        filled_no_canvas_match: prepared.rows.filter((row) => row.result.status === 'paste' && row.synthesized).length,
        out_of_scope_scores: prepared.summary.outOfScopeSubmissions,
        synthetic_missing: prepared.summary.synthesized,
        invalid_score: prepared.summary.error,
        ambiguous_id: prepared.rows.filter((row) => {
            let reason = String(row.result && row.result.reason || '').toLowerCase()
            return row.result.status === 'error' && (reason.includes('duplicate') || reason.includes('multiple'))
        }).length,
        blank_student_ids: prepared.summary.blankVisibleIds + prepared.summary.blankSubmissionIds,
        col_index: String(currentColumn.col_index || '')
    }
    summary.invalid_value = Math.max(0, summary.invalid_score - summary.ambiguous_id)

    let updates = prepared.rows
        .filter((row) => row.result.status === 'paste')
        .map((row) => ({
            synergy_id: String(row.synergyId || ''),
            score: row.result.value
        }))
    let operation = {
        id: `${Date.now()}-${++transferOperationCounter}`,
        generation: operationGeneration,
        courseDisplay: currentCourseDisplay,
        target: {
            colIndex: String(currentColumn.col_index || ''),
            headerId: String(currentColumn.header_id || ''),
            assignmentLabel: String(currentColumn.assignment_label || ''),
            altLabel: String(currentColumn.alt_label || '')
        },
        updates: updates
    }
    let response
    try {
        response = await sendMessageToTab(tabId, {
            from: 'sidepanel.js',
            to: 'synergy.js',
            title: 'paste_mapping',
            operation: operation
        })
    } finally {
        updates.splice(0, updates.length)
        operation.updates = []
    }

    if (!response || response.ok !== true) {
        let err = response && response.error ? response.error : 'Synergy paste request failed.'
        throw new Error(err)
    }

    return { ...summary, ...(response.result || {}) }
}

function formatPasteResultSummary(result, prefix = 'Done') {
    let value = result || {}
    let parts = [`${prefix}: ${Number(value.pushed || 0)}/${Number(value.matched || 0)} pushed`]
    let counters = [
        ['skipped_identical', 'unchanged'],
        ['user_skipped', 'skipped by missing preference'],
        ['synthetic_missing', 'missing Canvas submission/criterion'],
        ['invalid_value', 'invalid score'],
        ['ambiguous_id', 'ambiguous ID'],
        ['blank_student_ids', 'blank student ID'],
        ['failed_injection', 'write failed']
    ]
    counters.forEach(([key, label]) => {
        let count = Number(value[key] || 0)
        if (count > 0) {
            parts.push(`${count} ${label}`)
        }
    })
    return parts.join(', ')
}

async function copyTextToClipboard(text) {
    let value = String(text || '').trim()
    if (!value) {
        return false
    }

    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(value)
            return true
        }
    } catch (e) {
        // fall through to legacy copy path
    }

    try {
        let textarea = document.createElement('textarea')
        textarea.value = value
        textarea.setAttribute('readonly', 'readonly')
        textarea.style.position = 'fixed'
        textarea.style.left = '-9999px'
        textarea.style.top = '-9999px'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.focus()
        textarea.select()
        textarea.setSelectionRange(0, textarea.value.length)
        let copied = document.execCommand('copy')
        document.body.removeChild(textarea)
        return Boolean(copied)
    } catch (e) {
        return false
    }
}

function escapeHtmlText(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function getCanvasAssignmentUrl(assignment) {
    if (!assignment || !assignment.id) {
        return ''
    }

    let directUrl = String(assignment.html_url || assignment.assignment_url || '').trim()
    if (directUrl) {
        let parsed = parseCanvasUrl(directUrl)
        let selectedBaseUrl = normalizeCanvasBaseUrl(mapperState.canvasBaseUrl || '')
        if (parsed && (!selectedBaseUrl || parsed.origin === selectedBaseUrl)) {
            return parsed.href
        }
        return ''
    }

    let baseUrl = normalizeCanvasBaseUrl(mapperState.canvasBaseUrl || '')
    let courseId = String(assignment.course_id || mapperState.selectedCanvasCourseId || '').trim()
    let assignmentId = String(assignment.id || '').trim()
    if (!baseUrl || !courseId || !assignmentId) {
        return ''
    }

    return `${baseUrl}/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(assignmentId)}`
}

function getCanvasAssignmentLinkLabel(assignment) {
    let label = normalizeHeaderText(assignment && assignment.name ? assignment.name : assignment && assignment.id ? assignment.id : '')
    return label
}

function getCanvasAssignmentFormattedLinkParts(assignment) {
    let url = getCanvasAssignmentUrl(assignment)
    let label = getCanvasAssignmentLinkLabel(assignment)
    if (!url || !label) {
        return null
    }

    return {
        html: `View in Canvas: <a href="${escapeHtmlText(url)}">${escapeHtmlText(label)}</a>`,
        text: `View in Canvas: ${label} ${url}`
    }
}

async function copyHtmlToClipboard(html, textFallback = '') {
    let safeHtml = String(html || '').trim()
    let safeText = String(textFallback || '').trim()
    if (!safeHtml) {
        return false
    }

    try {
        if (
            navigator.clipboard &&
            typeof navigator.clipboard.write === 'function' &&
            typeof ClipboardItem !== 'undefined'
        ) {
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/html': new Blob([safeHtml], { type: 'text/html' }),
                    'text/plain': new Blob([safeText || safeHtml], { type: 'text/plain' })
                })
            ])
            return true
        }
    } catch (e) {
        // fall through to legacy copy paths
    }

    try {
        let container = document.createElement('div')
        container.innerHTML = safeHtml
        container.setAttribute('contenteditable', 'true')
        container.style.position = 'fixed'
        container.style.left = '-9999px'
        container.style.top = '-9999px'
        container.style.opacity = '0'
        document.body.appendChild(container)

        let selection = window.getSelection()
        let range = document.createRange()
        range.selectNodeContents(container)
        selection.removeAllRanges()
        selection.addRange(range)
        let copied = document.execCommand('copy')
        selection.removeAllRanges()
        document.body.removeChild(container)
        if (copied) {
            return true
        }
    } catch (e) {
        // fall through to plain text
    }

    return copyTextToClipboard(safeText)
}

function getCanvasShortDate(value) {
    if (!value) {
        return ''
    }

    let parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) {
        return ''
    }

    return parsed.toLocaleDateString('en-US', {
        month: 'numeric',
        day: 'numeric',
        year: 'numeric'
    })
}

function getSubmissionDisplayName(submission) {
    if (!submission || typeof submission !== 'object') {
        return 'Unknown student'
    }
    return String(submission.sortable_name || submission.short_name || submission.synergy_id || submission.canvas_id || 'Unknown student')
}

function getScoreTableRawSubmissionsForAssignment(assignmentId) {
    let safeAssignmentId = String(assignmentId || '')
    let submissions = safeAssignmentId ? mapperState.submissionsByAssignment[safeAssignmentId] : []
    return Array.isArray(submissions) ? submissions.slice() : []
}

function getCurrentSynergyStudentOrderMap(studentIds = null) {
    let orderMap = {}
    let ids = Array.isArray(studentIds)
        ? studentIds
        : Array.isArray(mapperState.synergyStudentIds)
            ? mapperState.synergyStudentIds
            : []
    ids.forEach((id, idx) => {
        let normalized = normalizeSynergyId(id)
        if (!normalized || Object.prototype.hasOwnProperty.call(orderMap, normalized)) {
            return
        }
        orderMap[normalized] = idx + 1
    })
    return orderMap
}

function buildScoreTableTarget(rubric, overrides = {}) {
    let safeRubric = rubric && typeof rubric === 'object' ? rubric : {}
    let rubricId = String(safeRubric.id || overrides.rubric_id || '').trim()
    if (!rubricId) {
        return null
    }

    let rubricLabel = normalizeHeaderText(
        overrides.rubric_label || safeRubric.alt_code || rubricId
    )
    let outcomeName = BsdScoreConversion.normalizeOutcomeName(
        overrides.outcome_name || safeRubric.alt_code || ''
    )
    let appliedRule = mapperState.settingsSnapshot
        ? BsdScoreConversion.findMatchingRule(outcomeName, mapperState.settingsSnapshot.config)
        : null

    return {
        col_index: String(overrides.col_index || '').trim(),
        rubric_id: rubricId,
        synergy_alt: normalizeHeaderText(overrides.synergy_alt || rubricLabel),
        rubric_label: rubricLabel,
        outcome_name: outcomeName,
        rule_id: appliedRule ? appliedRule.id : '',
        rule_label: appliedRule ? appliedRule.label : 'Fallback rounding',
        conversion_type: appliedRule ? appliedRule.conversion.type : 'legacy_rounding'
    }
}

function getEmptyScoreTablePreviewSummary() {
    return {
        comparedRows: 0,
        unchangedRows: 0,
        matchedRubricCells: 0,
        partialRubricCells: 0,
        syntheticRows: 0,
        skippedValues: 0,
        errorValues: 0
    }
}

function synergyPreviewValueMatches(currentValue, intendedValue) {
    return BsdScoreConversion.synergyScoreEntryMatches(currentValue, intendedValue)
}

function getScoreTableMappedTargetsForCard(card, assignment) {
    if (!card || card.length === 0 || !assignment) {
        return []
    }

    let rubricById = {}
    getRubrics(assignment).forEach((rubric) => {
        let rubricId = String(rubric && rubric.id ? rubric.id : '').trim()
        if (rubricId) {
            rubricById[rubricId] = rubric
        }
    })

    let targets = []
    let seen = new Set()
    getRowsForCard(card).each((_, rowEl) => {
        let row = $(rowEl)
        let mapping = getMappingFromRow(row)
        let colIndex = String(mapping.col_index || '').trim()
        let rubricId = String(mapping.rubric_id || '').trim()
        if (!colIndex || !rubricId) {
            return
        }

        let key = `${colIndex}::${rubricId}`
        if (seen.has(key)) {
            return
        }
        seen.add(key)

        let selectedSynAltOption = row.find('.bsd-syn-alt-select option:selected')
        let selectedCanvasAltOption = row.find('.bsd-canvas-alt-select option:selected')
        let rubric = rubricById[rubricId] || null
        let target = buildScoreTableTarget(rubric, {
            col_index: colIndex,
            rubric_id: rubricId,
            synergy_alt: normalizeHeaderText(
                selectedSynAltOption.attr('data-alt') ||
                selectedSynAltOption.text() ||
                mapping.synergy_alt ||
                colIndex
            ),
            rubric_label: normalizeHeaderText(
                selectedCanvasAltOption.attr('data-full-label') ||
                (rubric && rubric.alt_code ? rubric.alt_code : '') ||
                rubricId
            )
        })
        if (target) {
            targets.push(target)
        }
    })

    return targets
}

function getScoreTableDisplayTargetsForHelper(assignment) {
    return getRubrics(assignment)
        .map((rubric) => buildScoreTableTarget(rubric))
        .filter(Boolean)
}

function getAssignmentHelperSynergyComparison(assignment, columns) {
    let grouped = getSynergyColumnsByAssignment(Array.isArray(columns) ? columns : [])
    let normalizedCanvasTitle = normalizeForMatch(assignment && assignment.name ? assignment.name : '')
    let exactMatches = Object.keys(grouped).filter((assignmentName) => {
        return normalizedCanvasTitle && normalizeForMatch(assignmentName) === normalizedCanvasTitle
    })

    if (exactMatches.length === 0) {
        return {
            mode: 'no_assignment_match',
            message: 'No exact Synergy assignment-title match was found. Planned values are shown without changed/unchanged highlighting.',
            targets: []
        }
    }
    if (exactMatches.length > 1) {
        return {
            mode: 'ambiguous_assignment_match',
            message: 'More than one Synergy assignment has the same normalized title. Planned values are shown without changed/unchanged highlighting.',
            targets: []
        }
    }

    let matchedAssignmentName = exactMatches[0]
    let rubrics = getRubrics(assignment)
    let targets = []
    ;(grouped[matchedAssignmentName] || []).forEach((column) => {
        let synergyAlt = getSynergyColumnAltText(column)
        let matchedRubric = findBestAltMatch(synergyAlt, rubrics, altMatchThreshold)
        if (!matchedRubric || !matchedRubric.item) {
            return
        }
        let target = buildScoreTableTarget(matchedRubric.item, {
            col_index: String(column && column.col_index ? column.col_index : ''),
            synergy_alt: synergyAlt
        })
        if (target && target.col_index) {
            targets.push(target)
        }
    })

    if (targets.length === 0) {
        return {
            mode: 'no_alt_matches',
            message: `Synergy assignment “${matchedAssignmentName}” exists, but none of its visible ALT columns matched a Canvas target. Planned values are shown without changed/unchanged highlighting.`,
            targets: []
        }
    }

    return {
        mode: 'matched',
        message: `Comparing against the existing Synergy assignment “${matchedAssignmentName}”.`,
        targets: targets
    }
}

function buildScoreTableCompareState({
    submissions,
    displayTargets,
    comparisonTargets,
    previewCellsByStudentId,
    settingsSnapshot,
    visibleStudentIds = null,
    requireCompleteComparison = false,
    contextMode = 'mapper'
}) {
    let byStudentId = {}
    let summary = getEmptyScoreTablePreviewSummary()
    let groupedDisplayTargets = {}
    let groupedComparisonTargets = {}
    let syntheticByStudentId = {}

    ;(Array.isArray(displayTargets) ? displayTargets : []).forEach((target) => {
        let rubricId = String(target && target.rubric_id ? target.rubric_id : '').trim()
        if (!rubricId) {
            return
        }
        if (!groupedDisplayTargets[rubricId]) {
            groupedDisplayTargets[rubricId] = []
        }
        groupedDisplayTargets[rubricId].push(target)
    })

    ;(Array.isArray(comparisonTargets) ? comparisonTargets : []).forEach((target) => {
        let rubricId = String(target && target.rubric_id ? target.rubric_id : '').trim()
        let colIndex = String(target && target.col_index ? target.col_index : '').trim()
        if (!rubricId || !colIndex) {
            return
        }
        if (!groupedComparisonTargets[rubricId]) {
            groupedComparisonTargets[rubricId] = []
        }
        groupedComparisonTargets[rubricId].push(target)
    })

    let visibleSynergyIds = Object.keys(ensurePlainObject(previewCellsByStudentId))
    if (visibleSynergyIds.length === 0) {
        visibleSynergyIds = Array.isArray(visibleStudentIds)
            ? visibleStudentIds.slice()
            : Array.isArray(mapperState.synergyStudentIds)
                ? mapperState.synergyStudentIds.slice()
                : []
    }

    Object.keys(groupedDisplayTargets).forEach((rubricId) => {
        let targets = groupedComparisonTargets[rubricId] || []
        let firstTarget = groupedDisplayTargets[rubricId][0] || {}
        let prepared = BsdScoreConversion.preparePasteRows({
            visibleSynergyIds: visibleSynergyIds,
            submissions: submissions,
            rubricId: rubricId,
            outcomeName: firstTarget.outcome_name,
            snapshot: settingsSnapshot
        })
        if (!prepared.ok) {
            throw new Error(`Score conversion preview blocked: ${prepared.error}`)
        }

        prepared.rows.forEach((preparedRow) => {
            let synergyId = normalizeSynergyId(preparedRow.synergyId)
            if (!synergyId) {
                return
            }
            if (!byStudentId[synergyId]) {
                byStudentId[synergyId] = {
                    rowCompared: 0,
                    rowMatched: 0,
                    rowUnchanged: false,
                    pasteTargetCount: 0,
                    fullyComparedPasteTargetCount: 0,
                    hasPreviewError: false,
                    rubrics: {}
                }
            }
            let rowState = byStudentId[synergyId]
            let result = preparedRow.result || { status: 'error', reason: 'No prepared score result.' }
            let ruleText = result.rule
                ? ` Rule: ${result.rule.label} (${result.rule.conversionType}).`
                : result.source === 'legacy_rounding'
                    ? ' Uses fallback rounding.'
                    : ''
            let pasteValueText = String(result.value == null ? '' : result.value)
            let pasteState = {
                pasteStatus: String(result.status || 'error'),
                pasteValue: result.status === 'paste' ? pasteValueText : '',
                pasteReason: String(result.reason || ''),
                pasteTitle: result.status === 'paste'
                    ? contextMode === 'helper'
                        ? `Planned Synergy value: ${pasteValueText}.${ruleText}`
                        : `Will paste ${pasteValueText}.${ruleText}`
                    : result.status === 'skip'
                        ? contextMode === 'helper'
                            ? `No planned value: ${result.reason || 'Current settings skip this value.'}${ruleText}`
                            : `Will not paste: ${result.reason || 'Current settings skip this value.'}${ruleText}`
                        : `Cannot paste: ${result.reason || 'Invalid score.'}${ruleText}`
            }

            if (preparedRow.synthesized && !preparedRow.submission && !syntheticByStudentId[synergyId]) {
                syntheticByStudentId[synergyId] = {
                    synergy_id: synergyId,
                    short_name: 'No Canvas submission',
                    rubric_assessment: {},
                    missing: true,
                    late: false,
                    excused: false,
                    _bsd_synthetic_missing: true
                }
            }

            if (result.status === 'skip') {
                summary.skippedValues += 1
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'none',
                    title: `${result.reason || 'Current settings would skip this mapped value.'}${ruleText}`
                }
                return
            }
            if (result.status === 'error') {
                summary.errorValues += 1
                rowState.hasPreviewError = true
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'error',
                    title: `Cannot paste: ${result.reason || 'Invalid score.'}`
                }
                return
            }

            rowState.pasteTargetCount += 1

            let comparedCount = 0
            let matchedCount = 0

            targets.forEach((target) => {
                let colIndex = String(target && target.col_index ? target.col_index : '').trim()
                if (!colIndex) {
                    return
                }
                let currentRaw = previewCellsByStudentId &&
                    previewCellsByStudentId[synergyId] &&
                    Object.prototype.hasOwnProperty.call(previewCellsByStudentId[synergyId], colIndex)
                    ? previewCellsByStudentId[synergyId][colIndex]
                    : null
                if (currentRaw == null) {
                    return
                }

                comparedCount += 1
                if (synergyPreviewValueMatches(currentRaw, result.value)) {
                    matchedCount += 1
                }
            })

            let targetNames = targets
                .map((target) => normalizeHeaderText(target && target.synergy_alt ? target.synergy_alt : ''))
                .filter(Boolean)
            let targetSummary = targetNames.length > 0 ? targetNames.join(', ') : 'mapped Synergy targets'

            if (comparedCount === 0) {
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'none',
                    title: targets.length === 0
                        ? `No existing Synergy target is available for comparison.${ruleText}`
                        : `Current Synergy values for ${targetSummary} are not visible for comparison.${ruleText}`
                }
                return
            }

            rowState.rowCompared += comparedCount
            rowState.rowMatched += matchedCount
            if (comparedCount === targets.length) {
                rowState.fullyComparedPasteTargetCount += 1
            }

            if (requireCompleteComparison && comparedCount < targets.length) {
                summary.partialRubricCells += 1
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'partial',
                    title: `Only some current Synergy values for ${targetSummary} were available for comparison.${ruleText}`
                }
                return
            }

            if (matchedCount === comparedCount) {
                summary.matchedRubricCells += 1
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'match',
                    title: `Already matches in ${targetSummary}.${ruleText}`
                }
                return
            }

            if (matchedCount > 0) {
                summary.partialRubricCells += 1
                rowState.rubrics[rubricId] = {
                    ...pasteState,
                    status: 'partial',
                    title: `Some mapped targets already match in ${targetSummary}; others would change.${ruleText}`
                }
                return
            }

            rowState.rubrics[rubricId] = {
                ...pasteState,
                status: 'change',
                title: `Would overwrite ${targetSummary} with ${result.value}.${ruleText}`
            }
        })
    })

    Object.keys(byStudentId).forEach((synergyId) => {
        let rowState = byStudentId[synergyId]
        let hasCompleteCoverage = (
            rowState.pasteTargetCount > 0 &&
            rowState.fullyComparedPasteTargetCount === rowState.pasteTargetCount &&
            !rowState.hasPreviewError
        )
        rowState.rowUnchanged = (
            rowState.rowCompared > 0 &&
            rowState.rowMatched === rowState.rowCompared &&
            (!requireCompleteComparison || hasCompleteCoverage)
        )
        if (rowState.rowCompared > 0) {
            summary.comparedRows += 1
        }
        if (rowState.rowUnchanged) {
            summary.unchangedRows += 1
        }
    })
    summary.syntheticRows = Object.keys(syntheticByStudentId).length

    return {
        byStudentId: byStudentId,
        summary: summary,
        syntheticSubmissions: Object.values(syntheticByStudentId)
    }
}

function getScoreTableRowCompareState(submission) {
    let synergyId = normalizeSynergyId(submission && submission.synergy_id ? submission.synergy_id : '')
    if (!synergyId) {
        return null
    }
    let byStudentId = ensurePlainObject(scoreTableState.compareByStudentId)
    return byStudentId[synergyId] || null
}

function getScoreTableRubricCompareState(submission, rubricId) {
    let rowState = getScoreTableRowCompareState(submission)
    if (!rowState || !rowState.rubrics) {
        return null
    }
    return rowState.rubrics[String(rubricId || '')] || null
}

function getScoreTableSynergyScorePreview(submission) {
    let displayTargets = Array.isArray(scoreTableState.displayTargets) ? scoreTableState.displayTargets : []
    if (displayTargets.length === 0) {
        return {
            text: 'Not mapped',
            title: scoreTableState.contextMode === 'helper'
                ? 'This Canvas assignment has no rubric targets to convert.'
                : 'No mapped Synergy target will receive a score from this assignment.',
            status: 'skip'
        }
    }

    let rowState = getScoreTableRowCompareState(submission)
    let entries = displayTargets.map((target) => {
        let label = normalizeHeaderText(
            target && (target.synergy_alt || target.rubric_label)
                ? (target.synergy_alt || target.rubric_label)
                : 'Mapped target'
        )
        let rubricId = String(target && target.rubric_id ? target.rubric_id : '')
        let rubricState = rowState && rowState.rubrics ? rowState.rubrics[rubricId] : null
        if (!rubricState) {
            let settingsUnavailable = !mapperState.settingsSnapshot
            return {
                label: label,
                text: settingsUnavailable ? 'Error' : 'Unavailable',
                title: settingsUnavailable
                    ? `Cannot calculate: ${mapperState.settingsError || 'Score conversion settings are invalid.'}`
                    : 'No paste preview is available for this student and mapped target.',
                status: settingsUnavailable ? 'error' : 'unavailable'
            }
        }
        if (rubricState.pasteStatus === 'paste') {
            return {
                label: label,
                text: String(rubricState.pasteValue || ''),
                title: String(rubricState.pasteTitle || `Will paste ${rubricState.pasteValue}.`),
                status: 'paste'
            }
        }
        if (rubricState.pasteStatus === 'skip') {
            return {
                label: label,
                text: 'Skipped',
                title: String(rubricState.pasteTitle || rubricState.pasteReason || 'Current settings skip this value.'),
                status: 'skip'
            }
        }
        return {
            label: label,
            text: 'Error',
            title: String(rubricState.pasteTitle || rubricState.pasteReason || 'Cannot calculate a paste value.'),
            status: 'error'
        }
    })

    let showLabels = entries.length > 1
    let text = entries.map((entry) => showLabels ? `${entry.label}: ${entry.text}` : entry.text).join(' • ')
    let title = entries.map((entry) => `${entry.label}: ${entry.title}`).join('\n')
    let status = entries.some((entry) => entry.status === 'error')
        ? 'error'
        : entries.some((entry) => entry.status === 'unavailable')
            ? 'unavailable'
            : entries.every((entry) => entry.status === 'skip')
                ? 'skip'
                : entries.some((entry) => entry.status === 'skip')
                    ? 'mixed'
                    : 'paste'

    return { text: text, title: title, status: status }
}

function renderScoreTableModalMeta() {
    let subtitleEl = $('#bsd-score-table-subtitle')
    let noteEl = $('#bsd-score-table-note')
    if (subtitleEl.length === 0 || noteEl.length === 0) {
        return
    }

    let subtitle = String(scoreTableState.subtitleBase || '')
    let displayTargets = Array.isArray(scoreTableState.displayTargets) ? scoreTableState.displayTargets : []
    let previewStatus = String(scoreTableState.previewStatus || 'idle')
    let previewSummary = scoreTableState.previewSummary || getEmptyScoreTablePreviewSummary()
    let helperMode = scoreTableState.contextMode === 'helper'
    let comparisonMessage = String(scoreTableState.comparisonMessage || '').trim()
    let comparisonMessageHtml = comparisonMessage ? `${escapeHtmlText(comparisonMessage)} ` : ''
    let scoreColumnNote = helperMode
        ? '<b>Synergy Score</b> shows the value current conversion and missing-score settings would produce if each Canvas target were mapped. '
        : '<b>Synergy Score</b> shows the exact value Paste All will write after applying score conversion and missing-score settings. '
    let pointsColumnNote = '<b>Points*</b> show the Canvas entered score and are not pasted by the extension.'

    if (displayTargets.length === 0) {
        subtitleEl.text(subtitle)
        noteEl.html(
            (helperMode
                ? 'This Canvas assignment has no rubric targets to convert. '
                : 'Map at least one ALT row on this tile to preview which current Synergy values already match. ') +
            scoreColumnNote + pointsColumnNote
        )
        return
    }

    if (previewStatus === 'loading') {
        subtitleEl.text(`${subtitle} • checking current Synergy values`)
        noteEl.html(
            (helperMode
                ? 'Checking for an exact existing Synergy assignment and comparable ALT columns. '
                : 'Checking current Synergy values for this tile&apos;s mapped targets. ') +
            scoreColumnNote + pointsColumnNote
        )
        return
    }

    if (previewStatus === 'ready') {
        let hasComparedRows = previewSummary.comparedRows > 0
        let comparedText = hasComparedRows
            ? ` • ${previewSummary.unchangedRows} unchanged row${previewSummary.unchangedRows === 1 ? '' : 's'}`
            : ' • no visible mapped targets to compare'
        if (previewSummary.syntheticRows > 0) {
            comparedText += ` • ${previewSummary.syntheticRows} without Canvas submissions`
        }
        if (previewSummary.errorValues > 0) {
            comparedText += ` • ${previewSummary.errorValues} conversion error${previewSummary.errorValues === 1 ? '' : 's'}`
        }
        subtitleEl.text(`${subtitle}${comparedText}`)
        if (hasComparedRows) {
            noteEl.html(
                comparisonMessageHtml +
                (helperMode
                    ? 'Faded rows/cells already match current Synergy values; unmatched Canvas targets remain neutral. '
                    : 'Faded rows/cells already match current Synergy values for this tile&apos;s mapped targets. ') +
                scoreColumnNote + pointsColumnNote
            )
            return
        }
        noteEl.html(
            comparisonMessageHtml +
            'Targets are present, but no visible current Synergy values could be compared in this view. ' +
            scoreColumnNote + pointsColumnNote
        )
        return
    }

    if (previewStatus === 'not_applicable') {
        subtitleEl.text(`${subtitle} • no live comparison`)
        noteEl.html(
            (comparisonMessageHtml || 'No comparable existing Synergy targets were found. ') +
            scoreColumnNote + pointsColumnNote
        )
        return
    }

    if (previewStatus === 'unavailable') {
        subtitleEl.text(`${subtitle} • live compare unavailable`)
        noteEl.html(
            (helperMode ? comparisonMessageHtml : '') +
            `${escapeHtmlText(String(scoreTableState.previewError || 'Could not read current Synergy values.'))} ` +
            scoreColumnNote + pointsColumnNote
        )
        return
    }

    subtitleEl.text(subtitle)
    noteEl.html(scoreColumnNote + pointsColumnNote)
}

function getScoreTableCurrentSectionSubmissions(submissions, studentIds = null) {
    let list = Array.isArray(submissions) ? submissions : []
    let visibleIdSet = getSynergyStudentIdSet(
        Array.isArray(studentIds) ? studentIds : mapperState.synergyStudentIds
    )
    if (visibleIdSet.size === 0) {
        return list.slice()
    }

    return list.filter((submission) => {
        let synergyId = normalizeSynergyId(submission && submission.synergy_id ? submission.synergy_id : '')
        return synergyId && visibleIdSet.has(synergyId)
    })
}

function getCanvasSpeedGraderUrl(submission) {
    if (!submission || typeof submission !== 'object') {
        return ''
    }

    let baseUrl = normalizeCanvasBaseUrl(mapperState.canvasBaseUrl || '')
    let courseId = String(submission.course_id || '').trim()
    let assignmentId = String(submission.assign_id || '').trim()
    let studentId = String(submission.canvas_id || '').trim()
    if (!baseUrl || !courseId || !assignmentId || !studentId) {
        return ''
    }

    return `${baseUrl}/courses/${encodeURIComponent(courseId)}/gradebook/speed_grader?assignment_id=${encodeURIComponent(assignmentId)}&student_id=${encodeURIComponent(studentId)}`
}

function getRubricScoreCellText(submission, rubricId) {
    if (!submission || typeof submission !== 'object') {
        return ''
    }

    let assessment = submission.rubric_assessment
    if (!assessment || typeof assessment !== 'object') {
        return ''
    }

    if (!Object.prototype.hasOwnProperty.call(assessment, String(rubricId))) {
        return '???'
    }

    let criterion = assessment[String(rubricId)]
    if (!criterion || !Object.prototype.hasOwnProperty.call(criterion, 'points') || criterion.points == null) {
        return '???'
    }

    return String(criterion.points)
}

function compareSubmissionsForScoreTable(left, right) {
    let periodCompare = compareTextAsc(left && left.period ? left.period : '', right && right.period ? right.period : '')
    if (periodCompare !== 0) {
        return periodCompare
    }

    let nameCompare = compareTextAsc(getSubmissionDisplayName(left), getSubmissionDisplayName(right))
    if (nameCompare !== 0) {
        return nameCompare
    }

    return compareTextAsc(left && left.synergy_id ? left.synergy_id : '', right && right.synergy_id ? right.synergy_id : '')
}

function getScoreTableSynergyOrderValue(submission, orderMap = null) {
    let source = orderMap || scoreTableState.synergyOrderMap || {}
    let synergyId = normalizeSynergyId(submission && submission.synergy_id ? submission.synergy_id : '')
    if (synergyId && Object.prototype.hasOwnProperty.call(source, synergyId)) {
        return Number(source[synergyId])
    }
    return Number.MAX_SAFE_INTEGER
}

function getScoreTableSynergyOrderDisplay(submission, orderMap = null) {
    let value = getScoreTableSynergyOrderValue(submission, orderMap)
    return value === Number.MAX_SAFE_INTEGER ? '' : String(value)
}

function compareScoreTableSubmissionsBySynergyOrder(left, right, orderMap = null) {
    let leftOrder = getScoreTableSynergyOrderValue(left, orderMap)
    let rightOrder = getScoreTableSynergyOrderValue(right, orderMap)
    if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder
    }
    return compareSubmissionsForScoreTable(left, right)
}

function getScoreTableFlagCell(value) {
    return value ? '&#10003;' : ''
}

function scoreTableColumnHasValues(submissions, key) {
    let list = Array.isArray(submissions) ? submissions : []
    return list.some((submission) => {
        if (!submission || typeof submission !== 'object') {
            return false
        }
        let value = submission[key]
        return value != null && String(value).trim() !== ''
    })
}

function getScoreTableDateTimeText(value) {
    if (!value) {
        return ''
    }

    let parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) {
        return String(value)
    }

    return parsed.toLocaleString()
}

function compareScoreTableDateValues(leftValue, rightValue, sortDirection = 'asc') {
    let leftText = leftValue ? String(leftValue) : ''
    let rightText = rightValue ? String(rightValue) : ''
    let leftMs = leftText ? Date.parse(leftText) : Number.NaN
    let rightMs = rightText ? Date.parse(rightText) : Number.NaN
    let leftHasDate = !Number.isNaN(leftMs)
    let rightHasDate = !Number.isNaN(rightMs)

    if (leftHasDate && rightHasDate && leftMs !== rightMs) {
        return sortDirection === 'desc' ? rightMs - leftMs : leftMs - rightMs
    }
    if (leftHasDate !== rightHasDate) {
        return leftHasDate ? -1 : 1
    }
    if (leftText !== rightText) {
        let textCompare = compareTextAsc(leftText, rightText)
        return sortDirection === 'desc' ? -textCompare : textCompare
    }

    return 0
}

function getSortableScoreTableCellValue(rawValue) {
    if (rawValue == null) {
        return { rank: 3, text: '', number: 0 }
    }

    let text = String(rawValue).trim()
    if (!text) {
        return { rank: 3, text: '', number: 0 }
    }
    if (text === '???') {
        return { rank: 2, text: text, number: 0 }
    }

    let parsed = Number(text)
    if (Number.isFinite(parsed)) {
        return { rank: 0, text: text, number: parsed }
    }

    return { rank: 1, text: text, number: 0 }
}

function compareScoreTableCellValues(leftValue, rightValue, sortDirection = 'asc') {
    let left = getSortableScoreTableCellValue(leftValue)
    let right = getSortableScoreTableCellValue(rightValue)
    if (left.rank !== right.rank) {
        return left.rank - right.rank
    }

    if (left.rank === 0 && left.number !== right.number) {
        return sortDirection === 'desc' ? right.number - left.number : left.number - right.number
    }

    let textCompare = compareTextAsc(left.text, right.text)
    return sortDirection === 'desc' ? -textCompare : textCompare
}

function compareScoreTableSubmissions(left, right, sortKey = 'synergy_order', sortDirection = 'asc', orderMap = null) {
    let compare = 0

    if (sortKey === 'synergy_order') {
        compare = compareScoreTableSubmissionsBySynergyOrder(left, right, orderMap)
        if (compare !== 0) {
            return sortDirection === 'desc' ? -compare : compare
        }
        return 0
    }

    if (sortKey === 'period') {
        compare = compareTextAsc(left && left.period ? left.period : '', right && right.period ? right.period : '')
        compare = sortDirection === 'desc' ? -compare : compare
    } else if (sortKey === 'synergy_id') {
        compare = compareTextAsc(
            normalizeSynergyId(left && left.synergy_id ? left.synergy_id : ''),
            normalizeSynergyId(right && right.synergy_id ? right.synergy_id : '')
        )
        compare = sortDirection === 'desc' ? -compare : compare
    } else if (sortKey === 'name') {
        compare = compareTextAsc(getSubmissionDisplayName(left), getSubmissionDisplayName(right))
        compare = sortDirection === 'desc' ? -compare : compare
    } else if (sortKey === 'attempt') {
        compare = compareScoreTableCellValues(
            left && left.attempt != null ? String(left.attempt) : '',
            right && right.attempt != null ? String(right.attempt) : '',
            sortDirection
        )
    } else if (sortKey === 'submitted_at' || sortKey === 'graded_at') {
        compare = compareScoreTableDateValues(
            left && left[sortKey] ? left[sortKey] : '',
            right && right[sortKey] ? right[sortKey] : '',
            sortDirection
        )
    } else if (sortKey === 'missing' || sortKey === 'late' || sortKey === 'excused') {
        compare = Number(Boolean(left && left[sortKey])) - Number(Boolean(right && right[sortKey]))
        compare = sortDirection === 'desc' ? -compare : compare
    } else if (sortKey === 'synergy_score') {
        compare = compareScoreTableCellValues(
            getScoreTableSynergyScorePreview(left).text,
            getScoreTableSynergyScorePreview(right).text,
            sortDirection
        )
    } else if (sortKey === 'points') {
        compare = compareScoreTableCellValues(
            left && left.entered_score != null ? String(left.entered_score) : '',
            right && right.entered_score != null ? String(right.entered_score) : '',
            sortDirection
        )
    } else if (sortKey.startsWith('rubric:')) {
        let rubricId = String(sortKey.split(':').slice(1).join(':') || '')
        compare = compareScoreTableCellValues(
            getRubricScoreCellText(left, rubricId),
            getRubricScoreCellText(right, rubricId),
            sortDirection
        )
    }

    if (compare !== 0) {
        return compare
    }

    return compareScoreTableSubmissionsBySynergyOrder(left, right, orderMap)
}

function buildScoreTableFilterText(submission, rubrics) {
    let parts = [
        getScoreTableSynergyOrderDisplay(submission),
        submission && submission.period ? submission.period : '',
        submission && submission.synergy_id ? submission.synergy_id : '',
        submission && submission.canvas_id ? submission.canvas_id : '',
        submission && submission.short_name ? submission.short_name : '',
        submission && submission.sortable_name ? submission.sortable_name : '',
        submission && submission.attempt != null ? String(submission.attempt) : '',
        submission && submission.submitted_at ? submission.submitted_at : '',
        submission && submission.graded_at ? submission.graded_at : '',
        getScoreTableDateTimeText(submission && submission.submitted_at ? submission.submitted_at : ''),
        getScoreTableDateTimeText(submission && submission.graded_at ? submission.graded_at : ''),
        submission && submission.entered_score != null ? String(submission.entered_score) : '',
        getScoreTableSynergyScorePreview(submission).text,
        getScoreTableSynergyScorePreview(submission).title,
        submission && submission.missing ? 'missing' : '',
        submission && submission.late ? 'late' : '',
        submission && submission.excused ? 'excused' : ''
    ]

    ;(Array.isArray(rubrics) ? rubrics : []).forEach((rubric) => {
        parts.push(getRubricScoreCellText(submission, rubric && rubric.id ? rubric.id : ''))
        parts.push(rubric && rubric.alt_code ? rubric.alt_code : '')
        parts.push(rubric && rubric.alt_text ? rubric.alt_text : '')
    })

    return parts
        .join(' ')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
}

function getScoreTableSortIndicator(sortKey) {
    if (scoreTableState.sortKey !== sortKey) {
        return '&#8597;'
    }
    return scoreTableState.sortDirection === 'desc' ? '&#9660;' : '&#9650;'
}

function buildScoreTableHeaderCellHtml(label, sortKey, title = '') {
    let active = scoreTableState.sortKey === sortKey
    let ariaSort = active ? (scoreTableState.sortDirection === 'desc' ? 'descending' : 'ascending') : 'none'
    let buttonTitle = title ? ` title="${escapeHtmlText(title)}"` : ''
    return (
        `<th scope="col" aria-sort="${ariaSort}">` +
        `<button type="button" class="bsd-score-table-sort${active ? ' bsd-score-table-sort-active' : ''}" data-sort-key="${escapeHtmlText(sortKey)}"${buttonTitle}>` +
        `<span class="bsd-score-table-sort-label">${escapeHtmlText(label)}</span>` +
        `<span class="bsd-score-table-sort-indicator" aria-hidden="true">${getScoreTableSortIndicator(sortKey)}</span>` +
        `</button>` +
        `</th>`
    )
}

function updateScoreTableResults(visibleCount, totalCount, filterText = '') {
    let resultsEl = $('#bsd-score-table-results')
    if (resultsEl.length === 0) {
        return
    }

    if (totalCount <= 0) {
        resultsEl.text('No submissions loaded')
        return
    }

    if (filterText) {
        resultsEl.text(`Showing ${visibleCount} of ${totalCount} students`)
        return
    }

    resultsEl.text(`${totalCount} student${totalCount === 1 ? '' : 's'}`)
}

function applyScoreTableSearchFilter() {
    let searchEl = $('#bsd-score-table-search')
    let rows = $('#bsd-score-table tbody tr')
    let emptyEl = $('#bsd-score-table-empty')
    let wrapEl = $('#bsd-score-table-wrap')
    let noteEl = $('#bsd-score-table-note')
    let filterText = String(searchEl.val() || '').toLowerCase().trim()
    let totalCount = rows.length
    let visibleCount = 0

    rows.each((_, rowEl) => {
        let row = $(rowEl)
        let haystack = String(row.attr('data-filter') || '')
        let isVisible = !filterText || haystack.includes(filterText)
        row.toggleClass('bsd-hidden', !isVisible)
        if (isVisible) {
            visibleCount += 1
        }
    })

    updateScoreTableResults(visibleCount, totalCount, filterText)

    if (totalCount === 0) {
        let emptyMessage = scoreTableState.sourceSubmissionCount > 0
            ? 'No fetched submissions match the current Synergy section.'
            : 'No Canvas submissions were found for this assignment.'
        emptyEl.text(emptyMessage).removeClass('bsd-hidden')
        wrapEl.addClass('bsd-hidden')
        noteEl.addClass('bsd-hidden')
        return
    }

    wrapEl.removeClass('bsd-hidden')
    noteEl.removeClass('bsd-hidden')

    if (visibleCount === 0) {
        emptyEl.text('No rows match the current filter.').removeClass('bsd-hidden')
        return
    }

    emptyEl.addClass('bsd-hidden')
}

function renderScoreTableModalTable() {
    let rubrics = Array.isArray(scoreTableState.rubrics) ? scoreTableState.rubrics : []
    let submissions = Array.isArray(scoreTableState.submissions) ? scoreTableState.submissions.slice() : []
    let tableHead = $('#bsd-score-table thead')
    let tableBody = $('#bsd-score-table tbody')
    if (tableHead.length === 0 || tableBody.length === 0) {
        return
    }

    submissions.sort((left, right) => compareScoreTableSubmissions(
        left,
        right,
        scoreTableState.sortKey,
        scoreTableState.sortDirection,
        scoreTableState.synergyOrderMap
    ))
    renderScoreTableModalMeta()

    let showAttemptColumn = scoreTableColumnHasValues(submissions, 'attempt')
    let showSubmittedAtColumn = scoreTableColumnHasValues(submissions, 'submitted_at')

    let headerHtml = '<tr>'
    headerHtml += buildScoreTableHeaderCellHtml('Row', 'synergy_order', 'Match current Synergy row order')
    headerHtml += buildScoreTableHeaderCellHtml('Period', 'period')
    headerHtml += buildScoreTableHeaderCellHtml('Synergy ID', 'synergy_id')
    headerHtml += buildScoreTableHeaderCellHtml('Name', 'name')
    headerHtml += buildScoreTableHeaderCellHtml('Graded At', 'graded_at')

    rubrics.forEach((rubric) => {
        let label = String(rubric && rubric.alt_code ? rubric.alt_code : rubric && rubric.id ? rubric.id : '')
        let mappedRuleLabels = scoreTableState.displayTargets
            .filter((target) => String(target.rubric_id) === String(rubric && rubric.id ? rubric.id : ''))
            .map((target) => `${target.rule_label} (${target.conversion_type})`)
            .filter((value, index, list) => value && list.indexOf(value) === index)
        let title = [
            rubric && rubric.alt_code ? rubric.alt_code : '',
            rubric && rubric.alt_text ? rubric.alt_text : '',
            mappedRuleLabels.length > 0 ? `Conversion: ${mappedRuleLabels.join(', ')}` : ''
        ]
            .filter(Boolean)
            .join(' - ')
        headerHtml += buildScoreTableHeaderCellHtml(label, `rubric:${String(rubric && rubric.id ? rubric.id : '')}`, title)
    })

    headerHtml += buildScoreTableHeaderCellHtml(
        'Synergy Score',
        'synergy_score',
        scoreTableState.contextMode === 'helper'
            ? 'Planned values current score conversion and missing-score settings would produce if these Canvas targets were mapped'
            : 'Exact values Paste All will write to mapped Synergy targets after applying score conversion and missing-score settings'
    )

    headerHtml += buildScoreTableHeaderCellHtml('Missing', 'missing')
    headerHtml += buildScoreTableHeaderCellHtml('Late', 'late')
    headerHtml += buildScoreTableHeaderCellHtml('Excused', 'excused')
    headerHtml += buildScoreTableHeaderCellHtml('Points*', 'points', 'Canvas entered score')
    if (showAttemptColumn) {
        headerHtml += buildScoreTableHeaderCellHtml('Attempt', 'attempt')
    }
    if (showSubmittedAtColumn) {
        headerHtml += buildScoreTableHeaderCellHtml('Submitted At', 'submitted_at')
    }
    headerHtml += '</tr>'
    tableHead.html(headerHtml)

    let rowsHtml = ''
    submissions.forEach((submission) => {
        let name = getSubmissionDisplayName(submission)
        let speedGraderUrl = getCanvasSpeedGraderUrl(submission)
        let nameCell = escapeHtmlText(name)
        let submittedAtRaw = submission && submission.submitted_at ? String(submission.submitted_at) : ''
        let gradedAtRaw = submission && submission.graded_at ? String(submission.graded_at) : ''
        let submittedAtText = getScoreTableDateTimeText(submittedAtRaw)
        let gradedAtText = getScoreTableDateTimeText(gradedAtRaw)
        if (speedGraderUrl) {
            nameCell = `<a href="${escapeHtmlText(speedGraderUrl)}" target="_blank" rel="noopener noreferrer">${nameCell}</a>`
        }

        let rowCompareState = getScoreTableRowCompareState(submission)
        let rowClass = rowCompareState && rowCompareState.rowUnchanged ? ' class="bsd-score-table-row-unchanged"' : ''
        rowsHtml += `<tr${rowClass} data-filter="${escapeHtmlText(buildScoreTableFilterText(submission, rubrics))}">`
        rowsHtml += `<td class="bsd-score-table-row-order">${escapeHtmlText(getScoreTableSynergyOrderDisplay(submission, scoreTableState.synergyOrderMap))}</td>`
        rowsHtml += `<td>${escapeHtmlText(String(submission && submission.period ? submission.period : ''))}</td>`
        rowsHtml += `<td>${escapeHtmlText(String(submission && submission.synergy_id ? submission.synergy_id : ''))}</td>`
        rowsHtml += `<td class="bsd-score-table-name">${nameCell}</td>`
        rowsHtml += `<td class="bsd-score-table-date"${gradedAtRaw ? ` title="${escapeHtmlText(gradedAtRaw)}"` : ''}>${escapeHtmlText(gradedAtText)}</td>`

        rubrics.forEach((rubric) => {
            let scoreText = getRubricScoreCellText(submission, rubric && rubric.id ? rubric.id : '')
            let cellClasses = []
            if (scoreText === '???') {
                cellClasses.push('bsd-score-table-unknown')
            } else if (!scoreText) {
                cellClasses.push('bsd-score-table-empty')
            }

            let compareState = getScoreTableRubricCompareState(submission, rubric && rubric.id ? rubric.id : '')
            let cellTitle = ''
            if (compareState && compareState.title) {
                cellTitle = ` title="${escapeHtmlText(compareState.title)}"`
            }
            if (compareState && compareState.status === 'match') {
                cellClasses.push('bsd-score-table-preview-match')
            } else if (compareState && compareState.status === 'partial') {
                cellClasses.push('bsd-score-table-preview-partial')
            } else if (compareState && compareState.status === 'error') {
                cellClasses.push('bsd-score-table-preview-error')
            }

            rowsHtml += `<td class="${cellClasses.join(' ')}"${cellTitle}>${escapeHtmlText(scoreText)}</td>`
        })

        let synergyScore = getScoreTableSynergyScorePreview(submission)
        let synergyScoreClasses = ['bsd-score-table-synergy-score', `bsd-score-table-synergy-score-${synergyScore.status}`]
        rowsHtml += `<td class="${synergyScoreClasses.join(' ')}" title="${escapeHtmlText(synergyScore.title)}">${escapeHtmlText(synergyScore.text)}</td>`

        rowsHtml += `<td class="bsd-score-table-flag">${getScoreTableFlagCell(Boolean(submission && submission.missing))}</td>`
        rowsHtml += `<td class="bsd-score-table-flag">${getScoreTableFlagCell(Boolean(submission && submission.late))}</td>`
        rowsHtml += `<td class="bsd-score-table-flag">${getScoreTableFlagCell(Boolean(submission && submission.excused))}</td>`
        rowsHtml += `<td>${escapeHtmlText(submission && submission.entered_score != null ? String(submission.entered_score) : '')}</td>`
        if (showAttemptColumn) {
            rowsHtml += `<td class="bsd-score-table-attempt">${escapeHtmlText(submission && submission.attempt != null ? String(submission.attempt) : '')}</td>`
        }
        if (showSubmittedAtColumn) {
            rowsHtml += `<td class="bsd-score-table-date"${submittedAtRaw ? ` title="${escapeHtmlText(submittedAtRaw)}"` : ''}>${escapeHtmlText(submittedAtText)}</td>`
        }
        rowsHtml += '</tr>'
    })

    tableBody.html(rowsHtml)
    applyScoreTableSearchFilter()
}

function moveFocusOutsideScoreTableModal(modalEl, returnFocusEl) {
    if (!modalEl) {
        return
    }

    if (
        returnFocusEl &&
        returnFocusEl.isConnected &&
        !modalEl.contains(returnFocusEl) &&
        typeof returnFocusEl.focus === 'function'
    ) {
        try {
            returnFocusEl.focus({ preventScroll: true })
        } catch (e) {
            returnFocusEl.focus()
        }
    }

    let activeEl = document.activeElement
    if (activeEl && modalEl.contains(activeEl) && typeof activeEl.blur === 'function') {
        activeEl.blur()
    }
}

function closeScoreTableModal() {
    let modal = $('#bsd-score-table-modal')
    if (modal.length === 0) {
        return
    }

    let returnFocusEl = scoreTableState.returnFocusEl
    scoreTableState.contextMode = 'mapper'
    scoreTableState.assignmentId = ''
    scoreTableState.sourceSubmissionCount = 0
    scoreTableState.submissions = []
    scoreTableState.rubrics = []
    scoreTableState.displayTargets = []
    scoreTableState.comparisonTargets = []
    scoreTableState.comparisonMode = 'none'
    scoreTableState.comparisonMessage = ''
    scoreTableState.compareByStudentId = {}
    scoreTableState.previewStatus = 'idle'
    scoreTableState.previewSummary = null
    scoreTableState.previewError = ''
    scoreTableState.subtitleBase = ''
    scoreTableState.synergyOrderMap = {}
    scoreTableState.sortKey = 'synergy_order'
    scoreTableState.sortDirection = 'asc'
    scoreTableState.previewRequestId += 1
    scoreTableState.returnFocusEl = null
    moveFocusOutsideScoreTableModal(modal.get(0), returnFocusEl)
    modal.attr('inert', '').addClass('bsd-hidden').attr('aria-hidden', 'true')
}

function addScoreTableSyntheticSubmissions(syntheticSubmissions) {
    let synthetic = Array.isArray(syntheticSubmissions) ? syntheticSubmissions : []
    if (synthetic.length === 0) {
        return
    }
    let existingIds = getSynergyStudentIdSet(scoreTableState.submissions.map((item) => item && item.synergy_id))
    synthetic.forEach((submission) => {
        let synergyId = normalizeSynergyId(submission && submission.synergy_id ? submission.synergy_id : '')
        if (synergyId && !existingIds.has(synergyId)) {
            scoreTableState.submissions.push(submission)
            existingIds.add(synergyId)
        }
    })
}

function invalidateOpenScoreTablePreview(reason, mapperOnly = false) {
    if ($('#bsd-score-table-modal').hasClass('bsd-hidden') || scoreTableState.displayTargets.length === 0) {
        return
    }
    if (mapperOnly && scoreTableState.contextMode !== 'mapper') {
        return
    }
    scoreTableState.previewRequestId += 1
    scoreTableState.previewStatus = 'unavailable'
    scoreTableState.previewError = String(reason || 'Settings or mappings changed. Close and reopen the score table to refresh the preview.')
    scoreTableState.settingsFingerprint = ''
    scoreTableState.compareByStudentId = {}
    scoreTableState.previewSummary = getEmptyScoreTablePreviewSummary()
    renderScoreTableModalTable()
}

async function openScoreTableModal({
    assignmentId,
    contextMode = 'mapper',
    displayTargets = [],
    comparisonTargets = [],
    comparisonMode = 'none',
    comparisonMessage = '',
    comparisonError = '',
    studentIds = null,
    resolvedTab = null,
    returnFocusEl = null
}) {
    let safeAssignmentId = String(assignmentId || '')
    if (!safeAssignmentId) {
        setMapperStatus('Choose a Canvas assignment before opening the score table.', true)
        return
    }

    let assignment = getAssignmentById(mapperState.assignments, safeAssignmentId)
    if (!assignment) {
        setMapperStatus('Canvas assignment details were not found.', true)
        return
    }

    let visibleStudentIds = Array.isArray(studentIds)
        ? studentIds.map((id) => normalizeSynergyId(id)).filter(Boolean)
        : Array.isArray(mapperState.synergyStudentIds)
            ? mapperState.synergyStudentIds.slice()
            : []
    let visibleSynergyIdCount = getSynergyStudentIdSet(visibleStudentIds).size
    let hasSectionContext = visibleSynergyIdCount > 0
    let sourceSubmissions = getScoreTableRawSubmissionsForAssignment(safeAssignmentId)
    let submissions = getScoreTableCurrentSectionSubmissions(sourceSubmissions, visibleStudentIds)
    let rubrics = getRubrics(assignment)
    let safeDisplayTargets = Array.isArray(displayTargets) ? displayTargets.filter(Boolean) : []
    let safeComparisonTargets = Array.isArray(comparisonTargets)
        ? comparisonTargets.filter((target) => String(target && target.col_index ? target.col_index : '').trim())
        : []
    let titleEl = $('#bsd-score-table-title')
    let subtitleEl = $('#bsd-score-table-subtitle')
    let captionEl = $('#bsd-score-table-caption')
    let searchEl = $('#bsd-score-table-search')
    let modal = $('#bsd-score-table-modal')

    if (
        titleEl.length === 0 ||
        subtitleEl.length === 0 ||
        searchEl.length === 0 ||
        modal.length === 0
    ) {
        return
    }

    let assignmentName = String(assignment.name || safeAssignmentId)
    titleEl.text(`Canvas Score Table: ${assignmentName}`)
    captionEl.text(`Canvas score review for ${assignmentName}`)

    let missingCount = submissions.filter((submission) => Boolean(submission && submission.missing)).length
    let lateCount = submissions.filter((submission) => Boolean(submission && submission.late)).length
    let excusedCount = submissions.filter((submission) => Boolean(submission && submission.excused)).length
    let sectionSummary = hasSectionContext
        ? `${submissions.length} row${submissions.length === 1 ? '' : 's'} in current Synergy section`
        : `${submissions.length} fetched row${submissions.length === 1 ? '' : 's'}`
    if (hasSectionContext && sourceSubmissions.length !== submissions.length) {
        sectionSummary += ` (${sourceSubmissions.length} fetched)`
    }
    let subtitleBase =
        `${sectionSummary} • ` +
        `${rubrics.length} target${rubrics.length === 1 ? '' : 's'} • ` +
        `${missingCount} missing • ${lateCount} late • ${excusedCount} excused`

    scoreTableState.contextMode = contextMode === 'helper' ? 'helper' : 'mapper'
    scoreTableState.assignmentId = safeAssignmentId
    scoreTableState.sourceSubmissionCount = sourceSubmissions.length
    scoreTableState.submissions = submissions
    scoreTableState.rubrics = rubrics
    scoreTableState.displayTargets = safeDisplayTargets
    scoreTableState.comparisonTargets = safeComparisonTargets
    scoreTableState.comparisonMode = String(comparisonMode || 'none')
    scoreTableState.comparisonMessage = String(comparisonMessage || '')
    scoreTableState.compareByStudentId = {}
    scoreTableState.previewStatus = safeComparisonTargets.length > 0
        ? 'loading'
        : scoreTableState.contextMode === 'helper' && comparisonMode !== 'unavailable'
            ? 'not_applicable'
            : comparisonMode === 'unavailable'
                ? 'unavailable'
                : 'idle'
    scoreTableState.previewSummary = getEmptyScoreTablePreviewSummary()
    scoreTableState.previewError = String(comparisonError || '')
    scoreTableState.subtitleBase = subtitleBase
    scoreTableState.synergyOrderMap = getCurrentSynergyStudentOrderMap(visibleStudentIds)
    scoreTableState.sortKey = 'synergy_order'
    scoreTableState.sortDirection = 'asc'
    scoreTableState.previewRequestId += 1
    scoreTableState.settingsFingerprint = mapperState.settingsFingerprint
    scoreTableState.returnFocusEl = returnFocusEl || document.activeElement
    let previewRequestId = scoreTableState.previewRequestId
    let conversionPreview = null

    if (safeDisplayTargets.length > 0 && mapperState.settingsSnapshot) {
        try {
            conversionPreview = buildScoreTableCompareState({
                submissions: submissions,
                displayTargets: safeDisplayTargets,
                comparisonTargets: safeComparisonTargets,
                previewCellsByStudentId: {},
                settingsSnapshot: mapperState.settingsSnapshot,
                visibleStudentIds: visibleStudentIds,
                requireCompleteComparison: scoreTableState.contextMode === 'helper',
                contextMode: scoreTableState.contextMode
            })
            scoreTableState.compareByStudentId = conversionPreview.byStudentId
            scoreTableState.previewSummary = conversionPreview.summary
            addScoreTableSyntheticSubmissions(conversionPreview.syntheticSubmissions)
        } catch (e) {
            scoreTableState.previewStatus = 'unavailable'
            scoreTableState.previewError = e && e.message ? e.message : String(e)
        }
    } else if (safeDisplayTargets.length > 0) {
        scoreTableState.previewStatus = 'unavailable'
        scoreTableState.previewError = `Score conversion settings are invalid: ${mapperState.settingsError || 'Open Settings and review the rules.'}`
    }

    searchEl.val('')
    modal.removeAttr('inert').attr('aria-hidden', 'false').removeClass('bsd-hidden')
    renderScoreTableModalTable()

    window.setTimeout(() => {
        let input = searchEl.get(0)
        if (
            input &&
            !modal.hasClass('bsd-hidden') &&
            modal.attr('aria-hidden') === 'false' &&
            !modal.is('[inert]') &&
            typeof input.focus === 'function'
        ) {
            input.focus()
        }
    }, 0)

    if (safeComparisonTargets.length > 0 && mapperState.settingsSnapshot) {
        try {
            let tab = resolvedTab || await resolveSynergyTab()
            if (!tab) {
                throw new Error('Open the Synergy gradebook to preview overwrite differences.')
            }

            let preview = await requestSynergyScoreTablePreview(
                tab.id,
                safeComparisonTargets.map((target) => String(target.col_index || ''))
            )

            if (
                scoreTableState.previewRequestId !== previewRequestId ||
                scoreTableState.assignmentId !== safeAssignmentId
            ) {
                return
            }

            let previewCellsByStudentId = ensurePlainObject(preview && preview.cellsByStudentId)
            if (!mapperState.settingsSnapshot) {
                throw new Error(`Score conversion settings are invalid: ${mapperState.settingsError || 'Open Settings and review the rules.'}`)
            }
            let compareState = buildScoreTableCompareState({
                submissions: submissions,
                displayTargets: safeDisplayTargets,
                comparisonTargets: safeComparisonTargets,
                previewCellsByStudentId: previewCellsByStudentId,
                settingsSnapshot: mapperState.settingsSnapshot,
                visibleStudentIds: visibleStudentIds,
                requireCompleteComparison: scoreTableState.contextMode === 'helper',
                contextMode: scoreTableState.contextMode
            })
            scoreTableState.compareByStudentId = compareState.byStudentId
            scoreTableState.previewSummary = compareState.summary
            addScoreTableSyntheticSubmissions(compareState.syntheticSubmissions)
            scoreTableState.previewStatus = 'ready'
            scoreTableState.previewError = ''
        } catch (e) {
            if (
                scoreTableState.previewRequestId !== previewRequestId ||
                scoreTableState.assignmentId !== safeAssignmentId
            ) {
                return
            }

            scoreTableState.compareByStudentId = conversionPreview ? conversionPreview.byStudentId : {}
            scoreTableState.previewSummary = conversionPreview ? conversionPreview.summary : getEmptyScoreTablePreviewSummary()
            scoreTableState.previewStatus = 'unavailable'
            scoreTableState.previewError = e && e.message ? e.message : String(e)
        }

        renderScoreTableModalTable()
    }
}

async function openScoreTableModalForAssignment(assignmentId, card = null) {
    let assignment = getAssignmentById(mapperState.assignments, assignmentId)
    let mappedTargets = getScoreTableMappedTargetsForCard(card, assignment)
    await openScoreTableModal({
        assignmentId: assignmentId,
        contextMode: 'mapper',
        displayTargets: mappedTargets,
        comparisonTargets: mappedTargets,
        comparisonMode: mappedTargets.length > 0 ? 'matched' : 'none',
        studentIds: mapperState.synergyStudentIds,
        returnFocusEl: document.activeElement
    })
}

async function openScoreTableModalForAssignmentHelper(assignmentId, returnFocusEl = null) {
    let safeAssignmentId = String(assignmentId || '')
    let assignment = getAssignmentById(mapperState.assignments, safeAssignmentId)
    if (!assignment) {
        setMapperStatus('Choose a Canvas assignment in Assignment Helper before opening the score table.', true)
        return
    }

    let displayTargets = getScoreTableDisplayTargetsForHelper(assignment)
    let studentIds = Array.isArray(mapperState.synergyStudentIds) ? mapperState.synergyStudentIds.slice() : []
    let comparison = {
        mode: 'unavailable',
        message: 'Current Synergy assignment information could not be checked. Planned values are shown without changed/unchanged highlighting.',
        targets: []
    }
    let comparisonError = ''
    let tab = null

    try {
        tab = await resolveSynergyTab()
        if (!tab) {
            throw new Error('Open the Synergy gradebook to compare current values.')
        }
        let context = await requestSynergyMapperContext(tab.id)
        studentIds = Array.isArray(context.studentIds)
            ? context.studentIds.map((id) => normalizeSynergyId(id)).filter(Boolean)
            : studentIds
        comparison = getAssignmentHelperSynergyComparison(
            assignment,
            Array.isArray(context.columns) ? context.columns : []
        )
    } catch (e) {
        comparisonError = e && e.message ? e.message : String(e)
    }

    await openScoreTableModal({
        assignmentId: safeAssignmentId,
        contextMode: 'helper',
        displayTargets: displayTargets,
        comparisonTargets: comparison.targets,
        comparisonMode: comparison.mode,
        comparisonMessage: comparison.message,
        comparisonError: comparisonError,
        studentIds: studentIds,
        resolvedTab: tab,
        returnFocusEl: returnFocusEl || document.activeElement
    })
}

function updateCardScoreTableButtonState(card) {
    if (!card || card.length === 0) {
        return
    }

    let assignmentId = getCardCanvasAssignment(card)
    let submissions = getScoreTableCurrentSectionSubmissions(getScoreTableRawSubmissionsForAssignment(assignmentId))
    let enabled = Boolean(assignmentId && Array.isArray(submissions) && submissions.length > 0)
    card.find('.bsd-card-show-score-table').prop('disabled', !enabled)
}

function getSelectedCanvasAssignmentLabel(selectEl) {
    let selectedOption = selectEl.find('option:selected')
    let label = normalizeHeaderText(
        selectedOption.attr('data-full-label') || selectedOption.text()
    )
    if (!label || label.toLowerCase() === 'choose canvas assignment') {
        return ''
    }
    return label
}

function getOrCreateClipboardCopyTooltip() {
    let existing = document.getElementById('bsd-copy-tooltip')
    if (existing) {
        return existing
    }

    let root = document.getElementById('bsd-sidepanel') || document.body
    let tooltip = document.createElement('div')
    tooltip.id = 'bsd-copy-tooltip'
    tooltip.className = 'bsd-copy-tooltip'
    tooltip.setAttribute('role', 'status')
    tooltip.setAttribute('aria-live', 'polite')
    root.appendChild(tooltip)
    return tooltip
}

function showClipboardCopyTooltip(anchorEl, message = 'Copied to clipboard') {
    let anchor = anchorEl && anchorEl.length ? anchorEl[0] : anchorEl
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') {
        return
    }

    let tooltip = getOrCreateClipboardCopyTooltip()
    tooltip.textContent = String(message || 'Copied').trim() || 'Copied'
    tooltip.classList.remove('bsd-visible')

    if (clipboardCopyTooltipHideTimer) {
        window.clearTimeout(clipboardCopyTooltipHideTimer)
        clipboardCopyTooltipHideTimer = null
    }

    let rect = anchor.getBoundingClientRect()
    let margin = 8
    let offset = 8
    let tooltipWidth = tooltip.offsetWidth || 140
    let tooltipHeight = tooltip.offsetHeight || 24
    let left = rect.left + (rect.width / 2) - (tooltipWidth / 2)
    left = Math.max(margin, Math.min(left, window.innerWidth - tooltipWidth - margin))
    let top = rect.bottom + offset
    if (top + tooltipHeight + margin > window.innerHeight) {
        top = Math.max(margin, rect.top - tooltipHeight - offset)
    }

    tooltip.style.left = `${Math.round(left)}px`
    tooltip.style.top = `${Math.round(top)}px`
    tooltip.classList.add('bsd-visible')

    clipboardCopyTooltipHideTimer = window.setTimeout(() => {
        tooltip.classList.remove('bsd-visible')
        clipboardCopyTooltipHideTimer = null
    }, 950)
}

function normalizeMapperSortMethod(rawValue, fallback = defaultMapperSortMethod) {
    let value = String(rawValue || fallback || defaultMapperSortMethod)
    let allowed = ['canvas_recent_desc', 'canvas_name_asc', 'synergy_name_asc', 'synergy_order_ltr']
    if (!allowed.includes(value)) {
        return defaultMapperSortMethod
    }
    return value
}

function getMapperSortMethodLabel(sortMethod) {
    switch (normalizeMapperSortMethod(sortMethod)) {
        case 'canvas_name_asc':
            return 'Canvas Assignment A-Z'
        case 'synergy_name_asc':
            return 'Synergy Assignment A-Z'
        case 'synergy_order_ltr':
            return 'Synergy Left-Right'
        case 'canvas_recent_desc':
        default:
            return 'Most Recent First'
    }
}

function updateSortControlsFromState() {
    mapperState.sortMethod = normalizeMapperSortMethod(mapperState.sortMethod, defaultMapperSortMethod)
    $('#bsd-sort-method').val(mapperState.sortMethod)
}

function persistSortMethodFromUi() {
    mapperState.sortMethod = normalizeMapperSortMethod($('#bsd-sort-method').val(), mapperState.sortMethod)
    updateSortControlsFromState()
    chrome.storage.local.set({
        [mapperSortMethodStorageKey]: mapperState.sortMethod
    })
}

function ensurePlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {}
    }
    return value
}

function normalizeRubricAssessmentForCache(rawAssessment) {
    if (!rawAssessment || typeof rawAssessment !== 'object') {
        return null
    }

    let normalized = {}
    Object.keys(rawAssessment).forEach((rubricId) => {
        let criterion = rawAssessment[rubricId]
        if (!criterion || typeof criterion !== 'object') {
            return
        }

        if (Object.prototype.hasOwnProperty.call(criterion, 'points')) {
            normalized[String(rubricId)] = {
                points: criterion.points
            }
        } else {
            normalized[String(rubricId)] = {}
        }
    })

    return Object.keys(normalized).length > 0 ? normalized : null
}

function compactSubmissionForCache(submission) {
    let row = submission && typeof submission === 'object' ? submission : {}
    let compact = {
        course_id: String(row.course_id || ''),
        canvas_id: String(row.canvas_id || ''),
        assign_id: String(row.assign_id || ''),
        synergy_id: String(row.synergy_id || ''),
        short_name: String(row.short_name || ''),
        sortable_name: String(row.sortable_name || ''),
        period: String(row.period || ''),
        attempt: row.attempt == null ? null : row.attempt,
        submitted_at: row.submitted_at ? String(row.submitted_at) : '',
        graded_at: row.graded_at ? String(row.graded_at) : '',
        entered_score: row.entered_score == null ? null : row.entered_score,
        excused: Boolean(row.excused),
        late: Boolean(row.late),
        missing: Boolean(row.missing)
    }

    let rubric = normalizeRubricAssessmentForCache(row.rubric_assessment)
    if (rubric) {
        compact.rubric_assessment = rubric
    }

    return compact
}

function compactSubmissionsForCache(submissions) {
    if (!Array.isArray(submissions)) {
        return []
    }
    return submissions.map((submission) => compactSubmissionForCache(submission))
}

function getNormalizedSubmissionsByAssignmentForAssignments(assignments, source) {
    let list = Array.isArray(assignments) ? assignments : []
    let from = ensurePlainObject(source)
    let normalized = {}

    list.forEach((assignment) => {
        let assignmentId = String(assignment && assignment.id ? assignment.id : '')
        if (!assignmentId) {
            return
        }
        if (Object.prototype.hasOwnProperty.call(from, assignmentId) && Array.isArray(from[assignmentId])) {
            normalized[assignmentId] = compactSubmissionsForCache(from[assignmentId])
        }
    })

    return normalized
}

function getNormalizedSubmissionSyncForAssignments(assignments, source) {
    let list = Array.isArray(assignments) ? assignments : []
    let from = ensurePlainObject(source)
    let normalized = {}

    list.forEach((assignment) => {
        let assignmentId = String(assignment && assignment.id ? assignment.id : '')
        if (!assignmentId) {
            return
        }
        if (Object.prototype.hasOwnProperty.call(from, assignmentId)) {
            normalized[assignmentId] = String(from[assignmentId] || '')
        }
    })

    return normalized
}

function getAssignmentUpdatedAtMap(assignments) {
    let list = Array.isArray(assignments) ? assignments : []
    let map = {}
    list.forEach((assignment) => {
        let assignmentId = String(assignment && assignment.id ? assignment.id : '')
        if (!assignmentId) {
            return
        }
        map[assignmentId] = String(assignment && assignment.updated_at ? assignment.updated_at : '')
    })
    return map
}

function buildCanvasSubmissionSyncToken(updatedAtValue) {
    return `${canvasSubmissionSyncTokenVersion}|${String(updatedAtValue || '')}`
}

function needsSubmissionMetadataRefresh(submissions) {
    let list = Array.isArray(submissions) ? submissions : []
    if (list.length === 0) {
        return false
    }

    return list.some((submission) => {
        if (!submission || typeof submission !== 'object') {
            return false
        }

        return (
            !Object.prototype.hasOwnProperty.call(submission, 'attempt') ||
            !Object.prototype.hasOwnProperty.call(submission, 'submitted_at') ||
            !Object.prototype.hasOwnProperty.call(submission, 'graded_at')
        )
    })
}

function getCourseAssignmentsFromCache(courseId) {
    let safeCourseId = String(courseId || '')
    if (!safeCourseId) {
        return []
    }
    let assignments = mapperState.canvasAssignmentsByCourse[safeCourseId]
    return Array.isArray(assignments) ? assignments : []
}

function getCourseSubmissionsByAssignmentFromCache(courseId, assignments = null) {
    let safeCourseId = String(courseId || '')
    if (!safeCourseId) {
        return {}
    }

    let byCourse = ensurePlainObject(mapperState.submissionsByAssignmentByCourse)
    let source = ensurePlainObject(byCourse[safeCourseId])
    let targetAssignments = Array.isArray(assignments) ? assignments : getCourseAssignmentsFromCache(safeCourseId)
    return getNormalizedSubmissionsByAssignmentForAssignments(targetAssignments, source)
}

function getCourseSubmissionSyncMapFromCache(courseId, assignments = null) {
    let safeCourseId = String(courseId || '')
    if (!safeCourseId) {
        return {}
    }

    let byCourse = ensurePlainObject(mapperState.canvasSubmissionSyncByCourse)
    let source = ensurePlainObject(byCourse[safeCourseId])
    let targetAssignments = Array.isArray(assignments) ? assignments : getCourseAssignmentsFromCache(safeCourseId)
    return getNormalizedSubmissionSyncForAssignments(targetAssignments, source)
}

function setActiveCourseDataFromCache(courseId) {
    let safeCourseId = String(courseId || '')
    let assignments = getCourseAssignmentsFromCache(safeCourseId)
    let submissionsByAssignment = getCourseSubmissionsByAssignmentFromCache(safeCourseId, assignments)

    mapperState.selectedCanvasCourseId = safeCourseId
    mapperState.assignments = assignments
    mapperState.submissionsByAssignment = submissionsByAssignment
}

async function persistCanvasCourseCaches(courseId, assignments, submissionsByAssignment, syncMapByAssignment, baseUrl = '') {
    canvasCacheTrimmedForQuota = false
    let safeCourseId = String(courseId || '')
    let safeAssignments = Array.isArray(assignments) ? assignments : []
    let safeSubmissions = getNormalizedSubmissionsByAssignmentForAssignments(safeAssignments, submissionsByAssignment)
    let safeSyncMap = getNormalizedSubmissionSyncForAssignments(safeAssignments, syncMapByAssignment)

    mapperState.canvasAssignmentsByCourse = ensurePlainObject(mapperState.canvasAssignmentsByCourse)
    mapperState.submissionsByAssignmentByCourse = ensurePlainObject(mapperState.submissionsByAssignmentByCourse)
    mapperState.canvasSubmissionSyncByCourse = ensurePlainObject(mapperState.canvasSubmissionSyncByCourse)

    if (safeCourseId) {
        mapperState.canvasAssignmentsByCourse[safeCourseId] = safeAssignments
        mapperState.submissionsByAssignmentByCourse[safeCourseId] = safeSubmissions
        mapperState.canvasSubmissionSyncByCourse[safeCourseId] = safeSyncMap
    }

    setActiveCourseDataFromCache(mapperState.selectedCanvasCourseId || safeCourseId)

    let activeCourseId = String(mapperState.selectedCanvasCourseId || safeCourseId || '')
    let result = await BsdPrivateData.saveCourse({
        courseId: safeCourseId,
        assignments: safeAssignments,
        submissionsByAssignment: safeSubmissions,
        submissionSyncByAssignment: safeSyncMap,
        selectedCanvasCourseId: activeCourseId,
        canvasBaseUrl: String(baseUrl || mapperState.canvasBaseUrl || '')
    }, getPrivateDataWriteGeneration())
    canvasCacheTrimmedForQuota = Boolean(result && result.memoryOnly)
    return result
}

async function loadMapperStateFromStorage() {
    let local = await chrome.storage.local.get([
        synergyCanvasMatchStorageKey,
        mapperSortMethodStorageKey,
        mapperMappingsByPairStorageKey,
        manualAlignmentsByPairStorageKey,
        pasteAllExclusionsByPairStorageKey,
        mapperStorageKey
    ])
    let sync = await chrome.storage.sync.get([
        'roundUpFrom',
        'missingPref',
        BsdScoreConversion.STORAGE_KEY
    ])
    let privateSnapshot = await BsdPrivateData.loadSnapshot()

    let settingsResult = BsdScoreConversion.createSettingsSnapshot(sync, {
        configPresent: Object.prototype.hasOwnProperty.call(sync, BsdScoreConversion.STORAGE_KEY)
    })
    if (settingsResult.ok) {
        mapperState.settingsSnapshot = settingsResult.snapshot
        mapperState.settingsFingerprint = settingsResult.fingerprint
        mapperState.settingsError = ''
        mapperState.scoreConversionConfig = settingsResult.snapshot.config
    } else {
        mapperState.settingsSnapshot = null
        mapperState.settingsFingerprint = ''
        mapperState.settingsError = settingsResult.error
    }
    mapperState.sortMethod = normalizeMapperSortMethod(local[mapperSortMethodStorageKey], defaultMapperSortMethod)
    mapperState.mappings = normalizeMappingsArray(local[mapperStorageKey])
    mapperState.mappingsByPair = ensurePlainObject(local[mapperMappingsByPairStorageKey])
    mapperState.manualAlignmentsByPair = ensurePlainObject(local[manualAlignmentsByPairStorageKey])
    mapperState.pasteAllExclusionsByPair = ensurePlainObject(local[pasteAllExclusionsByPairStorageKey])
    mapperState.privacyGeneration = Number(privateSnapshot.generation || 0)
    mapperState.canvasBaseUrl = String(privateSnapshot.canvasBaseUrl || '')
    mapperState.selectedCanvasCourseId = String(privateSnapshot.selectedCanvasCourseId || '')
    mapperState.canvasIncludeConcludedCourses = false
    mapperState.canvasCourses = (Array.isArray(privateSnapshot.canvasCourses)
        ? privateSnapshot.canvasCourses
        : [])
        .filter((course) => course && course.id && (course.name || course.course_code))
        .map((course) => ({
            id: String(course.id),
            name: String(course.name || course.course_code).trim(),
            term_name: String(course.term_name || '').trim()
        }))
    mapperState.canvasAssignmentsByCourse = ensurePlainObject(privateSnapshot.canvasAssignmentsByCourse)
    mapperState.submissionsByAssignmentByCourse = ensurePlainObject(privateSnapshot.submissionsByAssignmentByCourse)
    mapperState.canvasSubmissionSyncByCourse = ensurePlainObject(privateSnapshot.canvasSubmissionSyncByCourse)
    mapperState.synergyCanvasCourseMatches =
        local[synergyCanvasMatchStorageKey] && typeof local[synergyCanvasMatchStorageKey] === 'object'
            ? local[synergyCanvasMatchStorageKey]
            : {}

    let selectedCourseId = mapperState.selectedCanvasCourseId
    setActiveCourseDataFromCache(selectedCourseId)

    syncMappingsFromCurrentPair()
    updateMapperReadyUi()
}

function setCanvasCourseStatus(text, isError = false) {
    syncCanvasAuthStateFromStatus(text, isError)
    if (mapperState.canvasAuthRequired) {
        $('#bsd-canvas-course-status').text('')
        return
    }
    $('#bsd-canvas-course-status')
        .css('color', isError ? '#f9b1b1' : '#b4f7fe')
        .text(text)
}

function setCanvasFetchStatus(text, isError = false) {
    syncCanvasAuthStateFromStatus(text, isError)
    if (mapperState.canvasAuthRequired) {
        $('#bsd-canvas-fetch-status').text('')
        return
    }
    $('#bsd-canvas-fetch-status')
        .css('color', isError ? '#f9b1b1' : '#b4f7fe')
        .text(text)
}

function isCanvasAuthRequiredMessage(text) {
    let normalized = String(text || '').trim().toLowerCase()
    if (!normalized) {
        return false
    }
    return (
        normalized.includes('canvas session expired or not authenticated') ||
        normalized.includes('user authorization required') ||
        normalized.includes('unauthenticated')
    )
}

function updateCanvasAuthRequiredUi() {
    let authRequired = Boolean(mapperState.canvasAuthRequired)
    $('#bsd-sidepanel').toggleClass('bsd-canvas-auth-required', authRequired)
    $('#bsd-canvas-auth-callout').toggleClass('bsd-hidden', !authRequired)
    $('.bsd-canvas-course-inline').toggleClass('bsd-hidden', authRequired)
    $('#bsd-canvas-assignment-summary').toggleClass('bsd-hidden', authRequired)
    $('#bsd-refresh-data').toggleClass('bsd-hidden', authRequired)
    $('#bsd-refresh-activity').toggleClass('bsd-hidden', authRequired || !refreshActionInFlight)
    $('#bsd-canvas-course-status').toggleClass('bsd-hidden', authRequired)
    $('#bsd-canvas-fetch-status').toggleClass('bsd-hidden', authRequired)
    $('#bsd-mapper-status').toggleClass('bsd-hidden', authRequired)
    $('#bsd-canvas-fetch-progress').toggleClass(
        'bsd-hidden',
        authRequired || canvasFetchProgressState.total <= 0
    )
    if (authRequired) {
        $('#bsd-mapper-status').text('')
        $('#bsd-no-submissions-callout').addClass('bsd-hidden')
    }
}

function setCanvasAuthRequired(active) {
    mapperState.canvasAuthRequired = Boolean(active)
    if (mapperState.canvasAuthRequired) {
        mapperState.assignmentHelperExpanded = false
    }
    updateCanvasAuthRequiredUi()
}

function syncCanvasAuthStateFromStatus(text, isError = false) {
    let shouldRequireAuth = Boolean(isError && isCanvasAuthRequiredMessage(text))
    if (shouldRequireAuth !== Boolean(mapperState.canvasAuthRequired)) {
        setCanvasAuthRequired(shouldRequireAuth)
    }
}

function clearCanvasFetchProgress() {
    canvasFetchProgressState = {
        total: 0,
        fetched: 0,
        active: 0
    }
    $('#bsd-canvas-fetch-progress-fetched').css({ width: '0%' })
    $('#bsd-canvas-fetch-progress-active').css({ left: '0%', width: '0%' })
    $('#bsd-canvas-fetch-progress-label').text('')
    $('#bsd-canvas-fetch-progress').addClass('bsd-hidden')
}

function setCanvasFetchProgress(total, fetched = 0, active = 0, label = '') {
    let safeTotal = Math.max(0, Number(total) || 0)
    if (safeTotal <= 0) {
        clearCanvasFetchProgress()
        return
    }

    let safeFetched = Math.max(0, Math.min(safeTotal, Number(fetched) || 0))
    let safeActive = Math.max(0, Math.min(safeTotal - safeFetched, Number(active) || 0))
    let safeRemaining = Math.max(0, safeTotal - safeFetched - safeActive)

    let fetchedPct = (safeFetched / safeTotal) * 100
    let activePct = (safeActive / safeTotal) * 100
    let activeLeftPct = fetchedPct

    canvasFetchProgressState = {
        total: safeTotal,
        fetched: safeFetched,
        active: safeActive
    }

    let defaultLabel = `${safeFetched}/${safeTotal} fetched`
    if (safeActive > 0) {
        defaultLabel += `, ${safeActive} in progress`
    }
    defaultLabel += `, ${safeRemaining} remaining`

    $('#bsd-canvas-fetch-progress-fetched').css({ width: `${fetchedPct}%` })
    $('#bsd-canvas-fetch-progress-active').css({
        left: `${activeLeftPct}%`,
        width: `${activePct}%`
    })
    $('#bsd-canvas-fetch-progress-label').text(String(label || defaultLabel))
    $('#bsd-canvas-fetch-progress').removeClass('bsd-hidden')
}

function isAbortError(error) {
    if (!error) {
        return false
    }
    if (error.name === 'AbortError') {
        return true
    }
    let message = String(error.message || error || '')
    return message.toLowerCase().includes('abort')
}

function updatePrimaryRefreshButtonUi() {
    let button = $('#bsd-refresh-data')
    if (button.length === 0) {
        return
    }

    let hasCourse = hasSelectedCanvasCourse()
    let hasFetched = hasCourse && hasFetchedSubmissionsReady()
    let isFetchMode = !hasFetched

    button
        .text('Refresh')
        .toggleClass('bsd-fetch-mode', isFetchMode)
        .attr(
            'title',
            isFetchMode
                ? 'Fetch Canvas scores and submissions for the selected course.'
                : 'Refresh Synergy context and re-run auto-match.'
        )
}

function updateCanvasActionButtons() {
    let hasCourse = Boolean(String($('#bsd-canvas-course-select').val() || mapperState.selectedCanvasCourseId || ''))
    let controlsDisabled = canvasFetchInFlight || refreshActionInFlight
    let hasAssignments = getCachedAssignmentsForSelectedCourse().length > 0
    let authRequired = Boolean(mapperState.canvasAuthRequired)

    $('#bsd-load-canvas-courses').prop('disabled', controlsDisabled)
    $('#bsd-canvas-course-select').prop('disabled', controlsDisabled)
    $('#bsd-refresh-data').prop('disabled', authRequired || !hasCourse || controlsDisabled)
    $('#bsd-copy-canvas-assignment').prop('disabled', controlsDisabled || !hasAssignments)
    $('#bsd-toggle-assignment-helper').prop('disabled', controlsDisabled || !hasAssignments)
    updateCopyCanvasAssignmentHelperUi()
    updatePrimaryRefreshButtonUi()
    updateCanvasAuthRequiredUi()
}

function setCanvasControlsDisabled(disabled) {
    canvasFetchInFlight = Boolean(disabled)
    updateCanvasActionButtons()
}

function stopCanvasFetch() {
    if (!canvasFetchInFlight || !canvasFetchController) {
        return
    }
    try {
        canvasFetchController.abort()
        setCanvasCourseStatus('Stopping Canvas fetch...')
        setCanvasFetchStatus('Stopping Canvas fetch...')
    } catch (e) {
        setCanvasCourseStatus('Could not stop fetch cleanly.', true)
        setCanvasFetchStatus('Could not stop fetch cleanly.', true)
    }
}

function beginCanvasFetch(statusText = '', statusChannel = 'course') {
    canvasFetchController = new AbortController()
    canvasFetchGeneration = mapperState.privacyGeneration
    setCanvasControlsDisabled(true)
    if (statusChannel === 'fetch') {
        clearCanvasFetchProgress()
    } else {
        clearCanvasFetchProgress()
    }
    if (statusText) {
        if (statusChannel === 'fetch') {
            setCanvasFetchStatus(statusText)
        } else {
            setCanvasCourseStatus(statusText)
            setCanvasFetchStatus('')
        }
    }
}

function getPrivateDataWriteGeneration() {
    return canvasFetchController ? canvasFetchGeneration : mapperState.privacyGeneration
}

function endCanvasFetch(statusText = '', isError = false, statusChannel = 'course') {
    canvasFetchController = null
    setCanvasControlsDisabled(false)
    if (statusChannel !== 'fetch') {
        clearCanvasFetchProgress()
    }
    if (statusText) {
        if (statusChannel === 'fetch') {
            setCanvasFetchStatus(statusText, isError)
        } else {
            setCanvasCourseStatus(statusText, isError)
        }
    }
}

function normalizeCanvasBaseUrl(url) {
    let parsed = parseCanvasUrl(url)
    return parsed ? parsed.origin : ''
}

async function resolveCanvasBaseUrlFromTabs() {
    let tabs = await chrome.tabs.query({})
    if (!Array.isArray(tabs) || tabs.length === 0) {
        return ''
    }

    let preferred = tabs.find((tab) => isCanvasUrl(tab.url) && String(tab.url).match(/\/courses\/\d+\//))
    if (!preferred) {
        preferred = tabs.find((tab) => isCanvasUrl(tab.url))
    }
    if (!preferred) {
        return ''
    }
    return normalizeCanvasBaseUrl(preferred.url)
}

async function ensureCanvasBaseUrl(forceFromTabs = false) {
    if (!forceFromTabs && mapperState.canvasBaseUrl) {
        return mapperState.canvasBaseUrl
    }

    let resolved = await resolveCanvasBaseUrlFromTabs()
    if (!resolved) {
        throw new Error('No Canvas tab found. Open an authenticated Canvas tab and click "Load Courses".')
    }
    mapperState.canvasBaseUrl = resolved
    await BsdPrivateData.saveCatalog({ canvasBaseUrl: resolved }, getPrivateDataWriteGeneration())
    return resolved
}

async function fetchCanvasJson(baseUrl, path) {
    let normalizedBaseUrl = normalizeCanvasBaseUrl(baseUrl)
    if (!normalizedBaseUrl) {
        throw new Error('Canvas URL is not an approved HTTPS Instructure tenant.')
    }
    let requestUrl = new URL(String(path || ''), `${normalizedBaseUrl}/`)
    if (!parseCanvasUrl(requestUrl.href) || requestUrl.origin !== normalizedBaseUrl) {
        throw new Error('Canvas request URL is outside the selected tenant.')
    }
    let response = await fetch(requestUrl.href, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: canvasFetchController ? canvasFetchController.signal : undefined
    })

    if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
            throw new Error('Canvas session expired or not authenticated. Open a logged-in Canvas tab, then try again.')
        }
        throw new Error(`Canvas request failed (HTTP ${Number(response.status) || 0}).`)
    }

    if (response.url) {
        let responseUrl = parseCanvasUrl(response.url)
        if (!responseUrl || responseUrl.origin !== normalizedBaseUrl) {
            throw new Error('Canvas response came from an unexpected origin.')
        }
    }

    return await response.json()
}

function getCanvasCourseDisplayName(course) {
    if (!course) {
        return ''
    }
    let term = String(course.term_name || '').trim()
    if (term) {
        return `${course.name} (${term})`
    }
    return String(course.name || '')
}

function extractCanvasCourseTermName(course) {
    if (!course || typeof course !== 'object') {
        return ''
    }

    let candidates = [
        course.term_name,
        course.term && course.term.name,
        course.enrollment_term && course.enrollment_term.name,
        course.term && course.term.sis_term_id,
        course.enrollment_term && course.enrollment_term.sis_term_id,
        course.sis_term_id
    ]

    for (let i = 0; i < candidates.length; i++) {
        let value = String(candidates[i] || '').trim()
        if (value) {
            return value
        }
    }

    return ''
}

function normalizeCourseFilterText(value) {
    return String(value || '').trim().toLowerCase()
}

function renderCanvasCourseOptions() {
    mapperState.canvasCourseFilter = ''
    let filteredCourses = mapperState.canvasCourses.slice()

    let selectedCourseId = String(mapperState.selectedCanvasCourseId || '')
    if (selectedCourseId && !filteredCourses.some((course) => String(course.id) === selectedCourseId)) {
        let selectedCourse = mapperState.canvasCourses.find((course) => String(course.id) === selectedCourseId)
        if (selectedCourse) {
            filteredCourses.unshift(selectedCourse)
        }
    }

    let select = $('#bsd-canvas-course-select')
    select.empty()
    select.append('<option value="">Choose Canvas course</option>')

    filteredCourses.forEach((course) => {
        let option = $('<option></option>')
            .attr('value', String(course.id))
            .text(getCanvasCourseDisplayName(course))
        if (String(course.id) === selectedCourseId) {
            option.attr('selected', true)
        }
        select.append(option)
    })

    updateCanvasActionButtons()
    updateCourseStepUi()
}

function getCachedAssignmentsForSelectedCourse() {
    let courseId = String(mapperState.selectedCanvasCourseId || '')
    if (!courseId) {
        return []
    }
    let assignments = mapperState.canvasAssignmentsByCourse[courseId]
    return Array.isArray(assignments) ? assignments : []
}

function renderCopyCanvasAssignmentOptions() {
    let select = $('#bsd-copy-canvas-assignment')
    if (select.length === 0) {
        return
    }

    let assignments = getCachedAssignmentsForSelectedCourse()
    let selectedCourseId = String(mapperState.selectedCanvasCourseId || '')
    let previousValue = String(select.val() || '')
    let controlsDisabled = canvasFetchInFlight || refreshActionInFlight

    select.empty()

    let placeholder = 'Choose Canvas assignment title'
    if (!selectedCourseId) {
        placeholder = 'Select Canvas course first'
    } else if (assignments.length === 0) {
        placeholder = 'Load Canvas assignments first'
    }

    select.append(
        $('<option></option>')
            .attr('value', '')
            .text(placeholder)
    )

    assignments.forEach((assignment) => {
        let assignmentId = String(assignment && assignment.id ? assignment.id : '')
        if (!assignmentId) {
            return
        }

        select.append(
            $('<option></option>')
                .attr('value', assignmentId)
                .text(String(assignment && assignment.name ? assignment.name : assignmentId))
        )
    })

    if (previousValue && assignments.some((assignment) => String(assignment.id) === previousValue)) {
        select.val(previousValue)
    }

    select.prop('disabled', controlsDisabled || assignments.length === 0)
    updateCopyCanvasAssignmentHelperUi()
}

function updateCopyCanvasAssignmentHelperUi() {
    let helper = $('#bsd-assignment-helper')
    let toggle = $('#bsd-toggle-assignment-helper')
    let body = $('#bsd-assignment-helper-body')
    if (helper.length === 0 || toggle.length === 0 || body.length === 0) {
        return
    }

    let hasAssignments = getCachedAssignmentsForSelectedCourse().length > 0
    if (!hasAssignments) {
        mapperState.assignmentHelperExpanded = false
    }

    let expanded = Boolean(mapperState.assignmentHelperExpanded && hasAssignments)
    toggle.text(expanded ? 'Hide Assignment Helper' : 'Show Assignment Helper')
    toggle.attr('aria-expanded', expanded ? 'true' : 'false')
    body.toggleClass('bsd-hidden', !expanded)
    helper.toggleClass('bsd-assignment-helper-open', expanded)
}

function renderCopyCanvasAssignmentDetails() {
    let panel = $('#bsd-copy-canvas-assignment-details')
    let nameEl = $('#bsd-copy-canvas-assignment-name')
    let linkRowEl = $('#bsd-copy-canvas-assignment-link-row')
    let linkEl = $('#bsd-copy-canvas-assignment-link')
    let showScoreTableButton = $('#bsd-copy-canvas-assignment-show-score-table')
    let copyNameButton = $('#bsd-copy-canvas-assignment-copy-name')
    let copyAssignDateButton = $('#bsd-copy-canvas-assignment-copy-assign-date')
    let copyDueDateButton = $('#bsd-copy-canvas-assignment-copy-due-date')
    let copyUrlButton = $('#bsd-copy-canvas-assignment-copy-url')
    let copyFormattedLinkButton = $('#bsd-copy-canvas-assignment-copy-formatted-link')
    let metaEl = $('#bsd-copy-canvas-assignment-meta')
    let outcomesEl = $('#bsd-copy-canvas-assignment-outcomes')
    if (
        panel.length === 0 ||
        nameEl.length === 0 ||
        linkRowEl.length === 0 ||
        linkEl.length === 0 ||
        showScoreTableButton.length === 0 ||
        copyNameButton.length === 0 ||
        copyAssignDateButton.length === 0 ||
        copyDueDateButton.length === 0 ||
        copyUrlButton.length === 0 ||
        copyFormattedLinkButton.length === 0 ||
        metaEl.length === 0 ||
        outcomesEl.length === 0
    ) {
        return
    }

    metaEl.find('.bsd-copy-assignment-meta-item').remove()
    outcomesEl.empty()

    let assignmentId = String(mapperState.copiedCanvasAssignmentId || '')
    let assignments = getCachedAssignmentsForSelectedCourse()
    let assignment = assignmentId ? getAssignmentById(assignments, assignmentId) : null
    if (!assignment) {
        mapperState.copiedCanvasAssignmentId = ''
        nameEl.text('')
        linkEl.attr('href', '#').removeAttr('title')
        linkEl.addClass('bsd-hidden')
        showScoreTableButton.prop('disabled', true)
        copyNameButton.prop('disabled', true)
        copyAssignDateButton.prop('disabled', true)
        copyDueDateButton.prop('disabled', true)
        copyUrlButton.prop('disabled', true)
        copyFormattedLinkButton.prop('disabled', true)
        linkRowEl.addClass('bsd-hidden')
        panel.addClass('bsd-hidden')
        return
    }

    let submissionsByAssignment = getStoredSubmissionsByAssignmentForCourse(assignments)
    let submissions = Array.isArray(submissionsByAssignment[assignmentId]) ? submissionsByAssignment[assignmentId] : []
    let sectionSubmissions = getScoreTableCurrentSectionSubmissions(submissions)
    let rubrics = getRubrics(assignment)
    let assignmentLabel = getCanvasAssignmentLinkLabel(assignment)
    let assignmentUrl = getCanvasAssignmentUrl(assignment)
    let shortAssignDate = getCanvasShortDate(assignment.created_at)
    let shortDueDate = getCanvasShortDate(assignment.due_at)

    nameEl.text(String(assignment.name || assignmentId))

    if (assignmentUrl) {
        linkEl.attr('href', assignmentUrl).attr('title', assignmentUrl)
        linkEl.removeClass('bsd-hidden')
    } else {
        linkEl.attr('href', '#').removeAttr('title')
        linkEl.addClass('bsd-hidden')
    }
    linkRowEl.toggleClass('bsd-hidden', !assignmentLabel && !assignmentUrl && !shortAssignDate && !shortDueDate)
    copyNameButton.prop('disabled', !assignmentLabel)
    showScoreTableButton.prop('disabled', sectionSubmissions.length === 0)
    copyAssignDateButton.prop('disabled', !shortAssignDate)
    copyDueDateButton.prop('disabled', !shortDueDate)
    copyUrlButton.prop('disabled', !assignmentUrl)
    copyFormattedLinkButton.prop('disabled', !assignmentUrl)

    let metaItems = [
        {
            label: 'Last graded at',
            value: getAssignmentUpdatedText(assignment)
        },
        {
            label: 'Submissions',
            value: String(submissions.length)
        },
        {
            label: 'Points',
            value: assignment.points_possible == null ? '-' : String(assignment.points_possible)
        },
        {
            label: 'Due',
            value: formatCanvasDateTime(assignment.due_at)
        }
    ]

    metaItems.forEach((item) => {
        let chip = $('<div class="bsd-copy-assignment-meta-item"></div>')
        chip.append($('<span class="bsd-copy-assignment-meta-label"></span>').text(`${item.label}:`))
        chip.append($('<span></span>').text(String(item.value || '-')))
        chip.insertBefore(showScoreTableButton)
    })

    if (rubrics.length === 0) {
        outcomesEl.append(
            $('<li class="bsd-copy-assignment-empty"></li>').text('No Canvas targets on this assignment.')
        )
    } else {
        rubrics.forEach((rubric) => {
            let item = $('<li></li>').text(getRubricOptionLabel(rubric))
            let matchText = getRubricMatchText(rubric)
            if (matchText) {
                item.attr('title', matchText)
            }
            outcomesEl.append(item)
        })
    }

    panel.removeClass('bsd-hidden')
}

function formatCanvasDateTime(value) {
    if (!value) {
        return '-'
    }
    let parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) {
        return String(value)
    }
    return parsed.toLocaleString()
}

function getMostRecentGradedAtFromSubmissions(submissions) {
    if (!Array.isArray(submissions) || submissions.length === 0) {
        return ''
    }

    let latestMs = 0
    let latestRaw = ''
    submissions.forEach((submission) => {
        let candidate = (submission && submission.graded_at) || ''
        if (!candidate) {
            return
        }
        let parsedMs = Date.parse(String(candidate))
        if (Number.isNaN(parsedMs)) {
            return
        }
        if (!latestRaw || parsedMs > latestMs) {
            latestMs = parsedMs
            latestRaw = String(candidate)
        }
    })

    return latestRaw
}

function getStoredSubmissionsByAssignmentForCourse(assignments) {
    let output = {}
    let incoming = mapperState.submissionsByAssignment || {}
    assignments.forEach((assignment) => {
        let assignmentId = String(assignment.id)
        output[assignmentId] = Array.isArray(incoming[assignmentId]) ? incoming[assignmentId] : []
    })
    return output
}

function renderCanvasAssignmentSummary() {
    let summaryDetails = $('#bsd-canvas-assignment-summary')
    let summaryText = summaryDetails.find('summary')
    let tbody = $('#bsd-canvas-summary-table tbody')
    tbody.empty()

    let assignments = getCachedAssignmentsForSelectedCourse()
    renderCopyCanvasAssignmentOptions()
    renderCopyCanvasAssignmentDetails()
    if (assignments.length === 0) {
        summaryText.text('No Canvas assignments loaded yet.')
        tbody.append('<tr><td colspan="3">No assignment data.</td></tr>')
        updateMapperReadyUi()
        return
    }

    let submissionsByAssignment = getStoredSubmissionsByAssignmentForCourse(assignments)
    let fetchedCount = 0
    let totalSubmissions = 0

    assignments.forEach((assignment) => {
        let assignmentId = String(assignment.id)
        let submissions = submissionsByAssignment[assignmentId] || []
        if (submissions.length > 0) {
            fetchedCount += 1
        }
        totalSubmissions += submissions.length

        let mostRecentGradedAt = getMostRecentGradedAtFromSubmissions(submissions)
        let updatedValue = mostRecentGradedAt || assignment.updated_at || assignment.due_at || assignment.created_at
        let row = $('<tr></tr>')
        row.append($('<td></td>').text(String(assignment.name || assignmentId)))
        row.append($('<td></td>').text(formatCanvasDateTime(updatedValue)))
        row.append($('<td></td>').text(String(submissions.length)))
        tbody.append(row)
    })

    summaryText.text(
        `Assignments: ${assignments.length}. With submissions: ${fetchedCount}. Total submissions: ${totalSubmissions}.`
    )
    updateMapperReadyUi()
}

function parseSectionPeriod(sectionName) {
    let match = String(sectionName || '').match(/Per\.\s*(\d+)/i)
    if (!match) {
        return ''
    }
    return String(match[1] || '')
}

function mapStudentsByCanvasId(students) {
    let mapped = {}
    students.forEach((student) => {
        let canvasId = String(student.canvas_id || '')
        if (!canvasId) {
            return
        }
        if (!mapped[canvasId]) {
            mapped[canvasId] = student
        }
    })
    return mapped
}

function addSynergyIdsToSubmissions(submissions, students) {
    let studentsByCanvasId = mapStudentsByCanvasId(students)
    let output = []
    let seen = new Set()
    let unmatched = 0

    submissions.forEach((submission) => {
        let key = String(submission.canvas_id || '')
        if (!key || !studentsByCanvasId[key]) {
            unmatched += 1
            return
        }

        let student = studentsByCanvasId[key]
        if (!student.synergy_id) {
            unmatched += 1
            return
        }

        let enriched = {
            ...submission,
            synergy_id: student.synergy_id,
            short_name: student.short_name,
            sortable_name: student.sortable_name,
            period: student.period
        }

        let dedupeKey = String(enriched.synergy_id || enriched.canvas_id || '')
        if (!dedupeKey || seen.has(dedupeKey)) {
            return
        }
        seen.add(dedupeKey)
        output.push(enriched)
    })

    return {
        submissions: output,
        unmatchedCount: unmatched
    }
}

function getCanvasUserCourseMatchIds(user) {
    let loginId = normalizeSynergyId(user && user.login_id)
    return loginId ? [loginId] : []
}

async function fetchCanvasStudentMatchIdsForCourse(courseId, baseUrl) {
    let page = 1
    let perPage = 100
    let matchIds = []
    let seen = new Set()

    while (true) {
        let users = await fetchCanvasJson(
            baseUrl,
            `/api/v1/courses/${courseId}/users?enrollment_type[]=student&per_page=${perPage}&page=${page}`
        )

        if (!Array.isArray(users) || users.length === 0) {
            break
        }

        users.forEach((user) => {
            let ids = getCanvasUserCourseMatchIds(user)
            ids.forEach((id) => {
                if (!seen.has(id)) {
                    seen.add(id)
                    matchIds.push(id)
                }
            })
        })

        if (users.length < perPage) {
            break
        }
        page += 1
    }

    return matchIds
}

async function filterCanvasCoursesBySynergyRoster(courses, baseUrl, synergyStudentIds) {
    if (!Array.isArray(courses) || courses.length === 0) {
        return {
            courses: [],
            matchCountsByCourseId: {},
            bestMatchedCourseId: '',
            bestMatchedCourseCount: 0
        }
    }

    let synergyIdSet = getSynergyStudentIdSet(synergyStudentIds)
    if (synergyIdSet.size === 0) {
        return {
            courses: courses.slice(),
            matchCountsByCourseId: {},
            bestMatchedCourseId: '',
            bestMatchedCourseCount: 0
        }
    }

    let matchCountsByCourseId = {}
    let matchedCourseRows = []
    let nextCourseIndex = 0
    let completedCourses = 0
    let activeCourses = 0
    let workerCount = Math.max(1, Math.min(canvasCourseRosterMatchConcurrency, courses.length))

    function updateCourseRosterMatchStatus(activeCourseName = '') {
        let label = `Matching Canvas rosters: ${completedCourses}/${courses.length} checked`
        if (activeCourses > 0) {
            label += `, ${activeCourses} in progress`
        }
        if (activeCourseName) {
            label += `: ${activeCourseName}`
        }
        setCanvasCourseStatus(label)
    }

    async function matchCourseWorker() {
        while (nextCourseIndex < courses.length) {
            let queueIndex = nextCourseIndex
            nextCourseIndex += 1

            let course = courses[queueIndex]
            if (!course || !course.id) {
                completedCourses += 1
                updateCourseRosterMatchStatus()
                continue
            }

            activeCourses += 1
            updateCourseRosterMatchStatus(course.name)

            try {
                let matchIds = await fetchCanvasStudentMatchIdsForCourse(course.id, baseUrl)
                let matchCount = 0
                matchIds.forEach((id) => {
                    if (synergyIdSet.has(id)) {
                        matchCount += 1
                    }
                })

                matchCountsByCourseId[String(course.id)] = matchCount
                if (matchCount > 0) {
                    matchedCourseRows.push({
                        course: {
                            ...course,
                            student_match_count: matchCount
                        },
                        matchCount: matchCount
                    })
                }
            } catch (e) {
                if (isAbortError(e)) {
                    throw e
                }
                matchCountsByCourseId[String(course.id)] = 0
                // Skip courses we cannot inspect and continue matching the rest.
            } finally {
                activeCourses = Math.max(0, activeCourses - 1)
                completedCourses += 1
                updateCourseRosterMatchStatus()
            }
        }
    }

    await Promise.all(Array.from({ length: workerCount }, () => matchCourseWorker()))

    matchedCourseRows.sort((a, b) => {
        if (b.matchCount !== a.matchCount) {
            return b.matchCount - a.matchCount
        }
        let nameCompare = String(a.course && a.course.name ? a.course.name : '').localeCompare(
            String(b.course && b.course.name ? b.course.name : '')
        )
        if (nameCompare !== 0) {
            return nameCompare
        }
        return String(a.course && a.course.term_name ? a.course.term_name : '').localeCompare(
            String(b.course && b.course.term_name ? b.course.term_name : '')
        )
    })

    let bestMatchedCourse = matchedCourseRows.length > 0 ? matchedCourseRows[0] : null
    return {
        courses: matchedCourseRows.map((row) => row.course),
        matchCountsByCourseId: matchCountsByCourseId,
        bestMatchedCourseId: bestMatchedCourse && bestMatchedCourse.course ? String(bestMatchedCourse.course.id || '') : '',
        bestMatchedCourseCount: bestMatchedCourse ? bestMatchedCourse.matchCount : 0
    }
}

async function fetchCanvasCourses(baseUrl, includeConcluded = false) {
    let perPage = 50
    let courses = []
    let states = includeConcluded ? ['active', 'concluded'] : ['active']

    for (let i = 0; i < states.length; i++) {
        let state = states[i]
        let page = 1

        while (true) {
            let stateLabel = state === 'concluded' ? 'concluded courses' : 'active courses'
            setCanvasCourseStatus(`Fetching Canvas ${stateLabel} (page ${page})...`)

            let path = state === 'concluded'
                ? `/api/v1/courses?enrollment_state=concluded&include[]=term&per_page=${perPage}&page=${page}`
                : `/api/v1/courses?enrollment_state=active&state[]=available&include[]=term&per_page=${perPage}&page=${page}`

            let data = await fetchCanvasJson(baseUrl, path)

            if (!Array.isArray(data) || data.length === 0) {
                break
            }

            data.forEach((course) => {
                if (!course || !course.id) {
                    return
                }
                let name = String(course.name || course.course_code || `Course ${course.id}`).trim()
                if (!name) {
                    return
                }
                courses.push({
                    id: String(course.id),
                    name: name,
                    term_name: extractCanvasCourseTermName(course)
                })
            })

            if (data.length < perPage) {
                break
            }
            page += 1
        }
    }

    let dedupe = {}
    courses.forEach((course) => {
        dedupe[String(course.id)] = course
    })

    let output = Object.values(dedupe)
    output.sort((a, b) => {
        let nameCompare = String(a.name || '').localeCompare(String(b.name || ''))
        if (nameCompare !== 0) {
            return nameCompare
        }
        return String(a.term_name || '').localeCompare(String(b.term_name || ''))
    })
    return output
}

async function fetchCanvasAssignmentsForCourse(courseId, baseUrl) {
    let perPage = 50
    let rowsByPage = {}

    setCanvasCourseStatus('Fetching assignments (page 1)...')
    let firstPageData = await fetchCanvasJson(
        baseUrl,
        `/api/v1/courses/${courseId}/assignments?include[]=rubric&order_by=due_at&per_page=${perPage}&page=1`
    )
    rowsByPage[1] = Array.isArray(firstPageData) ? firstPageData : []

    if (rowsByPage[1].length === perPage) {
        let workerCount = Math.max(1, Math.min(canvasAssignmentsFetchConcurrency, 8))
        let nextPage = 2
        let stopPageExclusive = Number.POSITIVE_INFINITY

        async function fetchPageWorker(workerId) {
            while (true) {
                if (nextPage >= stopPageExclusive) {
                    return
                }

                let page = nextPage
                nextPage += 1

                setCanvasCourseStatus(`Fetching assignments (page ${page}, worker ${workerId})...`)

                let pageData = await fetchCanvasJson(
                    baseUrl,
                    `/api/v1/courses/${courseId}/assignments?include[]=rubric&order_by=due_at&per_page=${perPage}&page=${page}`
                )
                let rows = Array.isArray(pageData) ? pageData : []
                rowsByPage[page] = rows

                if (rows.length === 0) {
                    stopPageExclusive = Math.min(stopPageExclusive, page)
                } else if (rows.length < perPage) {
                    stopPageExclusive = Math.min(stopPageExclusive, page + 1)
                }
            }
        }

        let workers = []
        for (let i = 0; i < workerCount; i++) {
            workers.push(fetchPageWorker(i + 1))
        }
        await Promise.all(workers)
    }

    let allRows = []
    Object.keys(rowsByPage)
        .map((pageKey) => Number(pageKey))
        .filter((page) => Number.isFinite(page))
        .sort((a, b) => a - b)
        .forEach((page) => {
            let rows = rowsByPage[page]
            if (Array.isArray(rows) && rows.length > 0) {
                allRows.push(...rows)
            }
        })

    let assignments = []
    allRows.forEach((item) => {
        let sourceRubric = Array.isArray(item.rubric) ? item.rubric : []
        let usesRubric = Boolean(item.use_rubric_for_grading || sourceRubric.length > 0)
        let published = item.published !== false
        if (!usesRubric || !published) {
            return
        }

        let rubric = sourceRubric.map((criterion) => ({
            id: String(criterion && criterion.id ? criterion.id : ''),
            description: String(criterion && criterion.description ? criterion.description : ''),
            long_description: String(criterion && criterion.long_description ? criterion.long_description : '')
        })).filter((criterion) => criterion.id)

        assignments.push({
            id: String(item.id),
            course_id: String(courseId),
            name: String(item.name || ''),
            html_url: String(item.html_url || ''),
            points_possible: item.points_possible,
            rubric: rubric,
            due_at: item.due_at,
            created_at: item.created_at,
            updated_at: item.updated_at
        })
    })

    assignments.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    return assignments
}

async function fetchCanvasStudentsForCourse(courseId, baseUrl) {
    let cached = mapperState.canvasStudentsByCourse[String(courseId)]
    if (Array.isArray(cached) && cached.length > 0) {
        return cached
    }

    let page = 1
    let perPage = 100
    let students = []
    let dedupe = new Set()

    while (true) {
        setCanvasFetchStatus(`Fetching students (page ${page})...`)
        let sections = await fetchCanvasJson(
            baseUrl,
            `/api/v1/courses/${courseId}/sections?include[]=students&per_page=${perPage}&page=${page}`
        )

        if (!Array.isArray(sections) || sections.length === 0) {
            break
        }

        sections.forEach((section) => {
            let period = parseSectionPeriod(section && section.name ? section.name : '')
            let sectionStudents = Array.isArray(section && section.students) ? section.students : []

            sectionStudents.forEach((student) => {
                let canvasId = String(student && student.id ? student.id : '')
                if (!canvasId || dedupe.has(canvasId)) {
                    return
                }
                dedupe.add(canvasId)

                students.push({
                    canvas_id: canvasId,
                    synergy_id: String(student && student.login_id ? student.login_id : ''),
                    short_name: String(student && student.short_name ? student.short_name : ''),
                    sortable_name: String(student && student.sortable_name ? student.sortable_name : ''),
                    period: period
                })
            })
        })

        if (sections.length < perPage) {
            break
        }
        page += 1
    }

    mapperState.canvasStudentsByCourse[String(courseId)] = students
    return students
}

async function fetchCanvasSubmissionsForAssignment(courseId, assignment, students, baseUrl, options = {}) {
    let showStatus = options.showStatus !== false
    let page = 1
    let perPage = 50
    let submissions = []

    while (true) {
        if (showStatus) {
            setCanvasFetchStatus(`Fetching submissions: ${assignment.name} (page ${page})...`)
        }
        let data = await fetchCanvasJson(
            baseUrl,
            `/api/v1/courses/${courseId}/assignments/${assignment.id}/submissions?include[]=rubric_assessment&per_page=${perPage}&page=${page}`
        )

        if (!Array.isArray(data) || data.length === 0) {
            break
        }

        data.forEach((item) => {
            let row = {
                course_id: String(courseId),
                canvas_id: String(item && item.user_id ? item.user_id : ''),
                assign_id: String(assignment.id),
                attempt: item && Object.prototype.hasOwnProperty.call(item, 'attempt') ? item.attempt : null,
                submitted_at: item ? item.submitted_at : null,
                graded_at: item ? item.graded_at : null,
                entered_score: item && Object.prototype.hasOwnProperty.call(item, 'entered_score') ? item.entered_score : null,
                excused: Boolean(item && item.excused),
                late: Boolean(item && item.late),
                missing: Boolean(item && item.missing)
            }

            let rubricAssessment = normalizeRubricAssessmentForCache(item ? item.rubric_assessment : null)
            if (rubricAssessment) {
                row.rubric_assessment = rubricAssessment
            }

            submissions.push(row)
        })

        if (data.length < perPage) {
            break
        }
        page += 1
    }

    let result = addSynergyIdsToSubmissions(submissions, students)
    return {
        submissions: compactSubmissionsForCache(result.submissions),
        unmatchedCount: result.unmatchedCount
    }
}

async function loadCanvasCourses(forceFromTabs = false, options = {}) {
    if (canvasFetchInFlight) {
        return
    }

    beginCanvasFetch('Connecting to Canvas...', 'course')
    try {
        let resetSelectedCourse = Boolean(options && options.resetSelectedCourse === true)
        let previousSelectedCourseId = String(mapperState.selectedCanvasCourseId || '')
        if (resetSelectedCourse) {
            mapperState.selectedCanvasCourseId = ''
        }
        let includeConcluded = false
        mapperState.canvasIncludeConcludedCourses = false

        let baseUrl = await ensureCanvasBaseUrl(forceFromTabs)
        let allCourses = await fetchCanvasCourses(baseUrl, includeConcluded)
        let rosterMatchResult = null
        let rosterMatchAttempted = false
        let usedStoredMatch = false
        let synergyRosterSize = 0

        let synergyStudentIds = []
        try {
            synergyStudentIds = await getSynergyStudentIdsForCourseFilter()
            synergyRosterSize = getSynergyStudentIdSet(synergyStudentIds).size
        } catch (e) {
            synergyStudentIds = []
            synergyRosterSize = 0
        }

        let storedMatch = getStoredCanvasCourseMatchForCurrentSynergyCourse()
        let storedCanvasCourseId = String(storedMatch && storedMatch.canvasCourseId ? storedMatch.canvasCourseId : '')
        if (storedCanvasCourseId) {
            usedStoredMatch = true
        }

        if (synergyStudentIds.length > 0 && !usedStoredMatch) {
            rosterMatchAttempted = true
            rosterMatchResult = await filterCanvasCoursesBySynergyRoster(allCourses, baseUrl, synergyStudentIds)
        } else if (synergyStudentIds.length > 0 && usedStoredMatch) {
            let storedExists = allCourses.some((course) => String(course.id) === storedCanvasCourseId)
            if (!storedExists) {
                usedStoredMatch = false
                rosterMatchAttempted = true
                rosterMatchResult = await filterCanvasCoursesBySynergyRoster(allCourses, baseUrl, synergyStudentIds)
            }
        }

        // Roster matching chooses the best default; it must not remove the
        // other active courses from the picker.
        mapperState.canvasCourses = allCourses
        await BsdPrivateData.saveCatalog({ canvasCourses: allCourses }, getPrivateDataWriteGeneration())

        let selectedFromStoredMatch = ''
        if (usedStoredMatch && storedCanvasCourseId && allCourses.some((course) => String(course.id) === storedCanvasCourseId)) {
            selectedFromStoredMatch = storedCanvasCourseId
        }
        let bestMatchedCourseId = String(
            rosterMatchResult && rosterMatchResult.bestMatchedCourseId ? rosterMatchResult.bestMatchedCourseId : ''
        )
        if (selectedFromStoredMatch) {
            mapperState.selectedCanvasCourseId = selectedFromStoredMatch
        } else if (bestMatchedCourseId && allCourses.some((course) => String(course.id) === bestMatchedCourseId)) {
            mapperState.selectedCanvasCourseId = bestMatchedCourseId
        } else if (
            !mapperState.selectedCanvasCourseId ||
            !allCourses.find((course) => String(course.id) === String(mapperState.selectedCanvasCourseId))
        ) {
            mapperState.selectedCanvasCourseId = allCourses.length > 0 ? String(allCourses[0].id) : ''
        }

        if (String(mapperState.selectedCanvasCourseId || '') !== previousSelectedCourseId) {
            await clearMapperDataForCourseChange(mapperState.selectedCanvasCourseId)
        }

        renderCanvasCourseOptions()
        if (mapperState.selectedCanvasCourseId) {
            await persistCanvasCourseMatchForCurrentSynergyCourse(
                mapperState.selectedCanvasCourseId,
                getCanvasCourseNameForId(mapperState.selectedCanvasCourseId, allCourses)
            )
            let summary = await loadCanvasAssignmentsForSelectedCourse({
                courseId: mapperState.selectedCanvasCourseId,
                manageLoading: false,
                forceRefresh: false,
                throwOnError: true
            })
            let assignmentText = summary ? ` Loaded ${summary.assignmentsCount} assignment(s).` : ''
            let scopeText = includeConcluded ? ' (including archived).' : '.'
            let filterText = ''
            if (usedStoredMatch && selectedFromStoredMatch) {
                let storedCanvasName = storedMatch && storedMatch.canvasCourseName
                    ? storedMatch.canvasCourseName
                    : getCanvasCourseNameForId(selectedFromStoredMatch, allCourses)
                let nameSuffix = storedCanvasName ? ` (${storedCanvasName})` : ''
                filterText = ` Restored saved Canvas match for this Synergy class${nameSuffix}.`
            } else if (rosterMatchAttempted) {
                let selectedCourseId = String(mapperState.selectedCanvasCourseId || '')
                let selectedCourseName = getCanvasCourseNameForId(selectedCourseId, allCourses)
                let selectedMatchCount = Number(
                    rosterMatchResult &&
                    rosterMatchResult.matchCountsByCourseId &&
                    Number.isFinite(rosterMatchResult.matchCountsByCourseId[selectedCourseId])
                        ? rosterMatchResult.matchCountsByCourseId[selectedCourseId]
                        : 0
                )
                let matchPercent = synergyRosterSize > 0
                    ? Math.round((selectedMatchCount / synergyRosterSize) * 100)
                    : 0

                if (bestMatchedCourseId && selectedCourseName && synergyRosterSize > 0) {
                    filterText = ` Selected ${selectedCourseName} from its ${selectedMatchCount}/${synergyRosterSize} student roster match (${matchPercent}%); showing all Canvas courses.`
                } else {
                    filterText = ' No Canvas course roster matched the current Synergy class; showing all Canvas courses.'
                }
            } else if (allCourses.length > 0) {
                filterText = ' Synergy roster matching unavailable; showing all Canvas courses.'
            }
            endCanvasFetch(`Loaded ${allCourses.length} Canvas course(s)${scopeText}${assignmentText}${filterText}`, false, 'course')
        } else {
            mapperState.selectedCanvasCourseId = ''
            await BsdPrivateData.saveCatalog({ selectedCanvasCourseId: '' }, getPrivateDataWriteGeneration())
            await loadMapperStateFromStorage()
            renderCanvasAssignmentSummary()
            updateMapperReadyUi()

            let noCoursesText = includeConcluded ? 'No active or archived Canvas courses found.' : 'No active Canvas courses found.'
            endCanvasFetch(noCoursesText, true, 'course')
        }
    } catch (e) {
        renderCanvasCourseOptions()
        renderCanvasAssignmentSummary()
        updateMapperReadyUi()
        if (isAbortError(e)) {
            endCanvasFetch('Canvas fetch stopped by user.', false, 'course')
            return
        }
        endCanvasFetch(`Canvas course load failed: ${e.message}`, true, 'course')
    }
}

async function loadCanvasAssignmentsForSelectedCourse(options = {}) {
    let selectedCourseId = String(options.courseId || $('#bsd-canvas-course-select').val() || mapperState.selectedCanvasCourseId || '')
    let manageLoading = options.manageLoading === true
    let forceRefresh = options.forceRefresh === true
    let throwOnError = options.throwOnError === true

    mapperState.selectedCanvasCourseId = selectedCourseId
    await BsdPrivateData.saveCatalog({ selectedCanvasCourseId: selectedCourseId }, getPrivateDataWriteGeneration())
    $('#bsd-canvas-course-select').val(selectedCourseId)
    updateCanvasActionButtons()

    if (!selectedCourseId) {
        renderCanvasAssignmentSummary()
        if (manageLoading) {
            endCanvasFetch('Select a Canvas course first.', true, 'course')
        } else {
            setCanvasCourseStatus('Select a Canvas course first.', true)
        }
        return null
    }

    if (manageLoading) {
        beginCanvasFetch('Loading assignment list for selected course...', 'course')
    }

    try {
        let baseUrl = await ensureCanvasBaseUrl(false)
        let assignments = getCourseAssignmentsFromCache(selectedCourseId)
        if (forceRefresh || !Array.isArray(assignments) || assignments.length === 0) {
            assignments = await fetchCanvasAssignmentsForCourse(selectedCourseId, baseUrl)
        }
        assignments = Array.isArray(assignments) ? assignments : []
        let submissionsByAssignment = getCourseSubmissionsByAssignmentFromCache(selectedCourseId, assignments)
        let submissionSyncMap = getCourseSubmissionSyncMapFromCache(selectedCourseId, assignments)
        let cacheResult = await persistCanvasCourseCaches(selectedCourseId, assignments, submissionsByAssignment, submissionSyncMap, baseUrl)
        if (!cacheResult || cacheResult.stored !== false) {
            await loadMapperStateFromStorage()
        }
        renderCanvasAssignmentSummary()
        updateCanvasActionButtons()

        let loadedText = `Loaded ${assignments.length} assignment(s). Click "Fetch Canvas Scores" to pull submissions.`
        if (canvasCacheTrimmedForQuota) {
            loadedText += ' This course is available only while this panel remains open because the private session cache is full.'
        }
        if (manageLoading) {
            endCanvasFetch(loadedText, false, 'course')
        } else {
            setCanvasCourseStatus(loadedText)
        }

        return {
            assignmentsCount: assignments.length
        }
    } catch (e) {
        renderCanvasAssignmentSummary()
        if (throwOnError) {
            throw e
        }
        if (isAbortError(e)) {
            if (manageLoading) {
                endCanvasFetch('Canvas fetch stopped by user.', false, 'course')
            } else {
                setCanvasCourseStatus('Canvas fetch stopped by user.')
            }
            return null
        }

        if (manageLoading) {
            endCanvasFetch(`Assignment load failed: ${e.message}`, true, 'course')
        } else {
            setCanvasCourseStatus(`Assignment load failed: ${e.message}`, true)
        }
        return null
    }
}

async function fetchAllCanvasDataForCourse(courseId, options = {}) {
    let manageLoading = options.manageLoading !== false
    let forceAssignmentsRefresh = options.forceAssignmentsRefresh === true
    let selectedCourseId = String(courseId || mapperState.selectedCanvasCourseId || '')

    if (!selectedCourseId) {
        renderCanvasAssignmentSummary()
        if (manageLoading) {
            endCanvasFetch('Select a Canvas course first.', true, 'fetch')
        } else {
            setCanvasFetchStatus('Select a Canvas course first.', true)
        }
        return null
    }

    mapperState.selectedCanvasCourseId = selectedCourseId
    await BsdPrivateData.saveCatalog({ selectedCanvasCourseId: selectedCourseId }, getPrivateDataWriteGeneration())
    await persistCanvasCourseMatchForCurrentSynergyCourse(
        selectedCourseId,
        getCanvasCourseNameForId(selectedCourseId)
    )
    $('#bsd-canvas-course-select').val(selectedCourseId)
    updateCanvasActionButtons()

    if (manageLoading) {
        beginCanvasFetch('Fetching all course assignments and submissions...', 'fetch')
    }

    try {
        await loadCanvasAssignmentsForSelectedCourse({
            courseId: selectedCourseId,
            manageLoading: false,
            // Refresh assignment metadata every fetch so updated_at comparison stays current.
            forceRefresh: true,
            throwOnError: true
        })

        let assignments = getCourseAssignmentsFromCache(selectedCourseId)
        assignments = Array.isArray(assignments) ? assignments : []
        let cachedSubmissionsByAssignment = getCourseSubmissionsByAssignmentFromCache(selectedCourseId, assignments)
        let cachedSubmissionSyncMap = getCourseSubmissionSyncMapFromCache(selectedCourseId, assignments)

        if (assignments.length === 0) {
            clearCanvasFetchProgress()
            let cacheResult = await persistCanvasCourseCaches(selectedCourseId, [], {}, {}, mapperState.canvasBaseUrl)
            if (!cacheResult || cacheResult.stored !== false) {
                await loadMapperStateFromStorage()
            }
            renderCanvasAssignmentSummary()
            let emptyMessage = 'No rubric-enabled published assignments found in selected course.'
            if (manageLoading) {
                endCanvasFetch(emptyMessage, false, 'fetch')
            } else {
                setCanvasFetchStatus(emptyMessage)
            }
            return {
                assignmentsCount: 0,
                unmatchedCount: 0
            }
        }

        let assignmentUpdatedAtMap = getAssignmentUpdatedAtMap(assignments)
        let assignmentsToFetch = []
        assignments.forEach((assignment) => {
            let assignmentId = String(assignment && assignment.id ? assignment.id : '')
            if (!assignmentId) {
                return
            }
            let hasSyncToken = Object.prototype.hasOwnProperty.call(cachedSubmissionSyncMap, assignmentId)
            let lastSyncedUpdatedAt = String(cachedSubmissionSyncMap[assignmentId] || '')
            let latestUpdatedAt = buildCanvasSubmissionSyncToken(assignmentUpdatedAtMap[assignmentId] || '')
            let cachedSubmissions = cachedSubmissionsByAssignment[assignmentId]
            let missingSubmissionMetadata = needsSubmissionMetadataRefresh(cachedSubmissions)
            let needsFetch =
                forceAssignmentsRefresh ||
                !hasSyncToken ||
                lastSyncedUpdatedAt !== latestUpdatedAt ||
                missingSubmissionMetadata
            if (needsFetch) {
                assignmentsToFetch.push(assignment)
            }
        })

        let totalAssignmentsCount = assignments.length
        let cachedAssignmentsCount = Math.max(0, totalAssignmentsCount - assignmentsToFetch.length)
        setCanvasFetchProgress(
            totalAssignmentsCount,
            cachedAssignmentsCount,
            0,
            `Ready: ${cachedAssignmentsCount}/${totalAssignmentsCount} cached, ${assignmentsToFetch.length} to fetch`
        )

        let submissionsByAssignment = { ...cachedSubmissionsByAssignment }
        let submissionSyncMap = { ...cachedSubmissionSyncMap }
        let unmatchedCount = 0
        let baseUrl = String(mapperState.canvasBaseUrl || '')

        if (assignmentsToFetch.length > 0) {
            baseUrl = await ensureCanvasBaseUrl(false)
            setCanvasFetchStatus(`Fetching student roster for ${assignmentsToFetch.length} updated assignment(s)...`)
            setCanvasFetchProgress(
                totalAssignmentsCount,
                cachedAssignmentsCount,
                0,
                `Preparing roster for ${assignmentsToFetch.length} updated assignment(s)`
            )
            let students = await fetchCanvasStudentsForCourse(selectedCourseId, baseUrl)
            let workerCount = Math.max(1, Math.min(canvasSubmissionsFetchConcurrency, assignmentsToFetch.length))
            let nextFetchIndex = 0
            let startedFetches = 0
            let completedFetches = 0
            let activeFetches = 0
            let fetchError = null

            function updateParallelFetchProgress(activeAssignmentName = '') {
                let fetchedOverall = cachedAssignmentsCount + completedFetches
                let remaining = Math.max(0, totalAssignmentsCount - fetchedOverall - activeFetches)
                let label = `${fetchedOverall}/${totalAssignmentsCount} fetched, ${activeFetches} in progress, ${remaining} remaining`
                if (activeFetches > 0 && activeAssignmentName) {
                    label = `Fetching ${Math.min(totalAssignmentsCount, fetchedOverall + 1)}/${totalAssignmentsCount}: ${activeAssignmentName}`
                }
                setCanvasFetchProgress(totalAssignmentsCount, fetchedOverall, activeFetches, label)
            }

            async function fetchAssignmentWorker() {
                while (nextFetchIndex < assignmentsToFetch.length) {
                    if (fetchError) {
                        return
                    }

                    let queueIndex = nextFetchIndex
                    nextFetchIndex += 1

                    let assignment = assignmentsToFetch[queueIndex]
                    let assignmentId = String(assignment && assignment.id ? assignment.id : '')
                    if (!assignmentId) {
                        continue
                    }

                    startedFetches += 1
                    activeFetches += 1
                    let startedOverall = cachedAssignmentsCount + startedFetches
                    setCanvasFetchStatus(`Fetching ${startedOverall}/${totalAssignmentsCount}: ${assignment.name}`)
                    updateParallelFetchProgress(assignment.name)

                    try {
                        let result = await fetchCanvasSubmissionsForAssignment(selectedCourseId, assignment, students, baseUrl, {
                            showStatus: false
                        })
                        submissionsByAssignment[assignmentId] = result.submissions
                        submissionSyncMap[assignmentId] = buildCanvasSubmissionSyncToken(
                            assignment && assignment.updated_at ? assignment.updated_at : ''
                        )
                        unmatchedCount += result.unmatchedCount
                    } catch (e) {
                        fetchError = e
                        throw e
                    } finally {
                        activeFetches = Math.max(0, activeFetches - 1)
                        completedFetches += 1
                        updateParallelFetchProgress()
                    }
                }
            }

            await Promise.all(Array.from({ length: workerCount }, () => fetchAssignmentWorker()))
            if (fetchError) {
                throw fetchError
            }
        } else {
            setCanvasFetchStatus(`No assignment updates detected; using cached submissions for ${assignments.length} assignment(s).`)
            setCanvasFetchProgress(
                totalAssignmentsCount,
                totalAssignmentsCount,
                0,
                `No assignment updates detected; using cached submissions for ${totalAssignmentsCount} assignment(s).`
            )
        }

        assignments.forEach((assignment) => {
            let assignmentId = String(assignment && assignment.id ? assignment.id : '')
            if (!assignmentId) {
                return
            }
            if (!Object.prototype.hasOwnProperty.call(submissionSyncMap, assignmentId)) {
                submissionSyncMap[assignmentId] = buildCanvasSubmissionSyncToken(
                    assignment && assignment.updated_at ? assignment.updated_at : ''
                )
            }
        })

        let cacheResult = await persistCanvasCourseCaches(selectedCourseId, assignments, submissionsByAssignment, submissionSyncMap, baseUrl)
        if (!cacheResult || cacheResult.stored !== false) {
            await loadMapperStateFromStorage()
        }
        renderCanvasAssignmentSummary()

        if (unmatchedCount > 0) {
            console.log(`Ignored ${unmatchedCount} Canvas submissions that did not map to fetched course students.`)
        }
        let fetchedAssignmentsCount = assignmentsToFetch.length
        let reusedAssignmentsCount = Math.max(0, assignments.length - fetchedAssignmentsCount)
        let doneMessage = `Fetched ${assignments.length} assignment(s) for selected course.`
        if (fetchedAssignmentsCount === 0) {
            doneMessage = `No assignment updates detected. Reused cached submissions for ${reusedAssignmentsCount} assignment(s).`
        } else if (reusedAssignmentsCount > 0) {
            doneMessage = `Fetched ${fetchedAssignmentsCount} updated assignment(s); reused cached submissions for ${reusedAssignmentsCount}.`
        }
        if (canvasCacheTrimmedForQuota) {
            doneMessage += ' Data is available only while this panel remains open because the private session cache is full.'
        }
        setCanvasFetchProgress(
            totalAssignmentsCount,
            totalAssignmentsCount,
            0,
            doneMessage
        )
        if (manageLoading) {
            endCanvasFetch(doneMessage, false, 'fetch')
        } else {
            setCanvasFetchStatus(doneMessage)
        }

        return {
            assignmentsCount: assignments.length,
            unmatchedCount: unmatchedCount,
            fetchedAssignmentsCount: fetchedAssignmentsCount,
            reusedAssignmentsCount: reusedAssignmentsCount
        }
    } catch (e) {
        renderCanvasAssignmentSummary()
        if (isAbortError(e)) {
            if (manageLoading) {
                endCanvasFetch('Canvas fetch stopped by user.', false, 'fetch')
            } else {
                setCanvasFetchStatus('Canvas fetch stopped by user.')
            }
            return null
        }
        if (manageLoading) {
            endCanvasFetch(`Canvas fetch failed: ${e.message}`, true, 'fetch')
        } else {
            setCanvasFetchStatus(`Canvas fetch failed: ${e.message}`, true)
        }
        return null
    }
}

async function clearMapperDataForCourseChange(selectedCourseId) {
    let safeCourseId = String(selectedCourseId || '')

    setActiveCourseDataFromCache(safeCourseId)
    mapperState.copiedCanvasAssignmentId = ''
    syncMappingsFromCurrentPair()

    suppressNextMappingsRefresh = true
    await BsdPrivateData.saveCatalog({
        selectedCanvasCourseId: safeCourseId
    }, getPrivateDataWriteGeneration())
    await chrome.storage.local.set({
        [mapperStorageKey]: normalizeMappingsArray(mapperState.mappings)
    })

    $('#bsd-map-cards').html('')
    mappingCardCounter = 0
    mappingRowCounter = 0

    renderCanvasAssignmentSummary()
    updateMapperReadyUi()
}

async function onCanvasCourseSelectionChanged(forceAssignmentsRefresh = false) {
    if (canvasFetchInFlight) {
        return
    }

    let previousCourseId = String(mapperState.selectedCanvasCourseId || '')
    let selectedCourseId = String($('#bsd-canvas-course-select').val() || '')
    let courseChanged = previousCourseId !== selectedCourseId

    if (courseChanged) {
        await clearMapperDataForCourseChange(selectedCourseId)
        if (Array.isArray(mapperState.mappings) && mapperState.mappings.length > 0) {
            setMapperStatus(`Canvas course changed. Restored ${mapperState.mappings.length} saved alignment row(s) for this course pair.`)
        } else {
            setMapperStatus('Canvas course changed. No saved alignments found for this course pair.')
        }
    } else {
        mapperState.selectedCanvasCourseId = selectedCourseId
        await BsdPrivateData.saveCatalog({ selectedCanvasCourseId: selectedCourseId }, getPrivateDataWriteGeneration())
    }
    await persistCanvasCourseMatchForCurrentSynergyCourse(
        selectedCourseId,
        getCanvasCourseNameForId(selectedCourseId)
    )

    await loadCanvasAssignmentsForSelectedCourse({
        courseId: selectedCourseId,
        manageLoading: true,
        forceRefresh: forceAssignmentsRefresh
    })
}

function normalizeHeaderText(text) {
    if (!text) {
        return ''
    }
    return String(text)
        .replace(/\s+/g, ' ')
        .replace(/[|]+/g, ' ')
        .trim()
}

function stripHtmlToText(text) {
    if (!text) {
        return ''
    }

    let raw = String(text)
    if (!/[<&]/.test(raw)) {
        return normalizeHeaderText(raw)
    }

    let parsed = new DOMParser().parseFromString(raw, 'text/html')
    return normalizeHeaderText(parsed.body ? parsed.body.textContent || '' : '')
}

function truncateText(text, maxLength = 96) {
    let clean = normalizeHeaderText(text)
    if (!clean) {
        return ''
    }
    if (clean.length <= maxLength) {
        return clean
    }
    return `${clean.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`
}

function getRubricDisplayParts(rubric) {
    let code = normalizeHeaderText(rubric && rubric.alt_code ? rubric.alt_code : '')
    let detail = stripHtmlToText(rubric && rubric.alt_text ? rubric.alt_text : '')
    return { code, detail }
}

function getRubricMatchText(rubric) {
    let parts = getRubricDisplayParts(rubric)
    return normalizeHeaderText(`${parts.code} ${parts.detail}`.trim())
}

function getRubricOptionLabel(rubric) {
    let parts = getRubricDisplayParts(rubric)
    let detail = truncateText(parts.detail, 48)

    if (parts.code && detail) {
        return `${parts.code} - ${detail}`
    }
    if (parts.code) {
        return parts.code
    }
    if (detail) {
        return detail
    }
    return `Rubric ${String(rubric && rubric.id ? rubric.id : '').trim() || '?'}`
}

function cleanSynergyAssignmentLabel(text) {
    let cleaned = normalizeHeaderText(text)
    if (!cleaned) {
        return ''
    }

    cleaned = cleaned
        .replace(/\s*\(\s*\d+\s*\)\s*$/g, '')
        .replace(/\s+due\s*:\s*\d{1,2}\/\d{1,2}\/\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)?/gi, ' ')
        .replace(/\s+pts?\s*:\s*\d+(?:\.\d+)?/gi, ' ')
        .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?)?\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()

    return cleaned
}

function normalizeForMatch(text) {
    if (!text) {
        return ''
    }

    return cleanSynergyAssignmentLabel(String(text))
        .toLowerCase()
        .replace(/\(\s*\d+\s*\)/g, ' ')
        .replace(/\bdue\b/g, ' ')
        .replace(/\bpts?\b/g, ' ')
        .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(am|pm)?\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

function levenshteinDistance(a, b) {
    let left = String(a || '')
    let right = String(b || '')
    if (left === right) {
        return 0
    }
    if (left.length === 0) {
        return right.length
    }
    if (right.length === 0) {
        return left.length
    }

    let prev = new Array(right.length + 1)
    let curr = new Array(right.length + 1)

    for (let j = 0; j <= right.length; j++) {
        prev[j] = j
    }

    for (let i = 1; i <= left.length; i++) {
        curr[0] = i
        for (let j = 1; j <= right.length; j++) {
            let cost = left[i - 1] === right[j - 1] ? 0 : 1
            curr[j] = Math.min(
                prev[j] + 1,
                curr[j - 1] + 1,
                prev[j - 1] + cost
            )
        }
        for (let j = 0; j <= right.length; j++) {
            prev[j] = curr[j]
        }
    }

    return prev[right.length]
}

function tokenOverlapScore(a, b) {
    let leftTokens = normalizeForMatch(a).split(' ').filter(Boolean)
    let rightTokens = normalizeForMatch(b).split(' ').filter(Boolean)
    if (leftTokens.length === 0 || rightTokens.length === 0) {
        return 0
    }

    let leftSet = new Set(leftTokens)
    let rightSet = new Set(rightTokens)
    let intersection = 0

    leftSet.forEach((token) => {
        if (rightSet.has(token)) {
            intersection += 1
        }
    })

    let union = new Set([...leftSet, ...rightSet]).size
    if (union === 0) {
        return 0
    }
    return intersection / union
}

function similarityScore(a, b) {
    let left = normalizeForMatch(a)
    let right = normalizeForMatch(b)
    if (!left || !right) {
        return 0
    }
    if (left === right) {
        return 1
    }

    let maxLen = Math.max(left.length, right.length)
    let lev = 1 - (levenshteinDistance(left, right) / maxLen)
    let token = tokenOverlapScore(left, right)
    let contains = 0
    if (left.includes(right) || right.includes(left)) {
        contains = Math.min(left.length, right.length) / maxLen
    }
    return Math.max(lev, token, contains)
}

function assignmentSimilarityScore(targetText, candidateText) {
    let target = normalizeForMatch(targetText)
    let candidate = normalizeForMatch(candidateText)
    if (!target || !candidate) {
        return 0
    }
    if (target === candidate) {
        return 1
    }

    let targetTokenCount = target.split(' ').filter(Boolean).length
    let candidateTokenCount = candidate.split(' ').filter(Boolean).length
    let canContainPriority = target.length >= 6 && targetTokenCount >= 2 && candidateTokenCount >= targetTokenCount

    // If the Synergy title appears inside the Canvas title, prioritize this over nearby fuzzy matches.
    if (canContainPriority && candidate.includes(target)) {
        let coverage = Math.min(1, target.length / Math.max(candidate.length, 1))
        return Math.min(0.995, 0.95 + (0.04 * coverage))
    }

    if (target.includes(candidate) && candidate.length >= 6 && candidateTokenCount >= 2) {
        let coverage = Math.min(1, candidate.length / Math.max(target.length, 1))
        return Math.min(0.9, 0.82 + (0.08 * coverage))
    }

    return similarityScore(target, candidate)
}

function normalizeTargetCodeToken(token) {
    let compact = String(token || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .trim()
    if (!compact) {
        return ''
    }

    let alphaNumeric = compact.match(/^([A-Z]+)(\d{1,2})$/)
    if (alphaNumeric) {
        return `${alphaNumeric[1]}${alphaNumeric[2].padStart(2, '0')}`
    }
    return compact
}

function extractTargetCodeTokens(text) {
    let source = String(text || '')
        .toUpperCase()
        .replace(/\[\s*\d+\s*\]/g, ' ')
    if (!source) {
        return []
    }

    let tokenSet = new Set()
    let pushToken = (token) => {
        let normalized = normalizeTargetCodeToken(token)
        if (normalized && normalized.length >= 4) {
            tokenSet.add(normalized)
        }
    }

    let dottedMatches = source.match(/[A-Z0-9]+(?:\.[A-Z0-9]+)+/g) || []
    dottedMatches.forEach((dotted) => {
        let parts = dotted
            .split('.')
            .map((part) => part.replace(/[^A-Z0-9]/g, '').trim())
            .filter(Boolean)
        if (parts.length < 2) {
            return
        }

        pushToken(parts.join(''))
        pushToken(parts.slice(-2).join(''))
        if (parts.length >= 3) {
            pushToken(parts.slice(-3).join(''))
        }
    })

    let alphaNumberRegex = /\b([A-Z]{2,})\s*[-_.]?\s*(\d{1,2})\b/g
    let alphaNumberMatch = null
    while ((alphaNumberMatch = alphaNumberRegex.exec(source)) !== null) {
        pushToken(`${alphaNumberMatch[1]}${alphaNumberMatch[2]}`)
    }

    let alphaLetterRegex = /\b([A-Z]{2,})\s*[-_.]?\s*([A-Z])\b/g
    let alphaLetterMatch = null
    while ((alphaLetterMatch = alphaLetterRegex.exec(source)) !== null) {
        pushToken(`${alphaLetterMatch[1]}${alphaLetterMatch[2]}`)
    }

    return Array.from(tokenSet)
}

function targetCodeSimilarityScore(leftText, rightText) {
    let leftTokens = extractTargetCodeTokens(leftText)
    let rightTokens = extractTargetCodeTokens(rightText)
    if (leftTokens.length === 0 || rightTokens.length === 0) {
        return 0
    }

    let rightSet = new Set(rightTokens)
    for (let i = 0; i < leftTokens.length; i++) {
        if (rightSet.has(leftTokens[i])) {
            return 1
        }
    }

    for (let i = 0; i < leftTokens.length; i++) {
        let left = leftTokens[i]
        for (let j = 0; j < rightTokens.length; j++) {
            let right = rightTokens[j]
            if (left.length >= 5 && right.includes(left)) {
                return 0.92
            }
            if (right.length >= 5 && left.includes(right)) {
                return 0.92
            }

            let leftMatch = left.match(/^([A-Z]+)(\d{2})$/)
            let rightMatch = right.match(/^([A-Z]+)(\d{2})$/)
            if (leftMatch && rightMatch && leftMatch[2] === rightMatch[2]) {
                if (leftMatch[1].includes(rightMatch[1]) || rightMatch[1].includes(leftMatch[1])) {
                    return 0.95
                }
            }
        }
    }

    return 0
}

function altSimilarityScore(synergyAlt, rubricText) {
    let base = similarityScore(synergyAlt, rubricText)
    let code = targetCodeSimilarityScore(synergyAlt, rubricText)

    let left = normalizeForMatch(synergyAlt)
    let right = normalizeForMatch(rubricText)
    let contains = 0
    if (left.length >= 5 && right.includes(left)) {
        contains = 0.9
    } else if (right.length >= 5 && left.includes(right)) {
        contains = 0.85
    }

    return Math.max(base, code, contains)
}

function findBestMatch(targetText, candidates, getText, threshold = 0.5, scoreFn = similarityScore) {
    let best = null
    let bestScore = -1
    candidates.forEach((candidate) => {
        let candidateText = getText(candidate)
        let score = scoreFn(targetText, candidateText)
        if (score > bestScore) {
            best = candidate
            bestScore = score
        }
    })

    if (!best || bestScore < threshold) {
        return null
    }

    return {
        item: best,
        score: bestScore
    }
}

function findBestAltMatch(targetAlt, rubrics, threshold = altMatchThreshold) {
    let best = null
    let bestScore = -1
    rubrics.forEach((rubric) => {
        let rubricText = getRubricMatchText(rubric)
        let score = altSimilarityScore(targetAlt, rubricText)
        if (score > bestScore) {
            best = rubric
            bestScore = score
        }
    })

    if (!best || bestScore < threshold) {
        return null
    }

    return {
        item: best,
        score: bestScore
    }
}

function getVisibleSynergyColumns() {
    return Array.isArray(mapperState.columns) ? mapperState.columns : []
}

function getSynergyColumnByIndex(colIndex) {
    let wanted = String(colIndex || '')
    if (!wanted) {
        return null
    }
    let columns = getVisibleSynergyColumns()
    for (let i = 0; i < columns.length; i++) {
        if (String(columns[i].col_index) === wanted) {
            return columns[i]
        }
    }
    return null
}

function getSynergyColumnByHeaderId(headerId) {
    let wanted = String(headerId || '').trim()
    if (!wanted) {
        return null
    }
    let columns = getVisibleSynergyColumns()
    for (let i = 0; i < columns.length; i++) {
        if (String(columns[i].header_id || '').trim() === wanted) {
            return columns[i]
        }
    }
    return null
}

function getSynergyColumnAltText(column) {
    if (!column || typeof column !== 'object') {
        return ''
    }
    return normalizeHeaderText(column.alt_label || column.label || '')
}

function getResolvedSynergyAssignmentForColumn(column, groupedColumns = null) {
    if (!column || typeof column !== 'object') {
        return ''
    }
    let grouped = groupedColumns || getSynergyColumnsByAssignment()
    let raw = cleanSynergyAssignmentLabel(column.assignment_label || '')
    let resolved = resolveSynergyAssignmentName(raw, grouped)
    return resolved || raw
}

function doesSynergyColumnMatchStoredMapping(column, mapping, groupedColumns = null) {
    if (!column || !mapping) {
        return false
    }

    let stored = normalizeMappingRecord(mapping)
    let storedHeaderId = String(stored.synergy_header_id || '').trim()
    let storedAssignment = cleanSynergyAssignmentLabel(stored.synergy_assignment || '')
    let resolvedStoredAssignment = resolveStoredSynergyAssignmentName(storedAssignment, groupedColumns)
    let storedAltKey = getStableSynergyAltKey(stored.synergy_alt, storedHeaderId)

    if (storedHeaderId && String(column.header_id || '').trim() !== storedHeaderId) {
        return false
    }

    if (resolvedStoredAssignment) {
        let columnAssignment = getResolvedSynergyAssignmentForColumn(column, groupedColumns)
        if (columnAssignment !== resolvedStoredAssignment) {
            return false
        }
    }

    if (storedAltKey) {
        let columnAltKey = normalizeForMatch(getSynergyColumnAltText(column))
        if (!columnAltKey || columnAltKey !== storedAltKey) {
            return false
        }
    }

    return true
}

function resolveSynergyColumnForStoredMapping(mapping, groupedColumns = null) {
    let stored = normalizeMappingRecord(mapping)
    let grouped = groupedColumns || getSynergyColumnsByAssignment()
    let storedColIndex = String(stored.col_index || '').trim()
    let storedHeaderId = String(stored.synergy_header_id || '').trim()
    let storedAssignment = cleanSynergyAssignmentLabel(stored.synergy_assignment || '')
    let resolvedAssignment = resolveStoredSynergyAssignmentName(storedAssignment, grouped)
    let storedAlt = normalizeHeaderText(stored.synergy_alt || '')
    let storedAltKey = getStableSynergyAltKey(storedAlt, storedHeaderId)
    let byIndex = storedColIndex ? getSynergyColumnByIndex(storedColIndex) : null

    let assignmentColumns = []
    if (resolvedAssignment && Array.isArray(grouped[resolvedAssignment])) {
        assignmentColumns = grouped[resolvedAssignment]
    }

    if (storedHeaderId) {
        let byHeaderId = getSynergyColumnByHeaderId(storedHeaderId)
        if (byHeaderId && doesSynergyColumnMatchStoredMapping(byHeaderId, stored, grouped)) {
            return byHeaderId
        }
    }

    if (storedAltKey && assignmentColumns.length > 0) {
        let exactAltMatches = assignmentColumns.filter((column) => {
            return normalizeForMatch(getSynergyColumnAltText(column)) === storedAltKey
        })
        if (exactAltMatches.length === 1) {
            return exactAltMatches[0]
        }
        if (
            exactAltMatches.length > 1 &&
            byIndex &&
            exactAltMatches.some((column) => String(column.col_index || '') === String(byIndex.col_index || ''))
        ) {
            return byIndex
        }
        return null
    }

    if (!storedHeaderId && !storedAltKey && assignmentColumns.length === 1) {
        return assignmentColumns[0]
    }

    return null
}

function reconcileStoredMappingToVisibleColumns(mapping, groupedColumns = null) {
    let normalized = normalizeMappingRecord(mapping)
    let grouped = groupedColumns || getSynergyColumnsByAssignment()
    let column = resolveSynergyColumnForStoredMapping(normalized, grouped)

    if (!column) {
        normalized.col_index = ''
        return normalized
    }

    normalized.col_index = String(column.col_index || '')
    normalized.synergy_header_id = String(column.header_id || normalized.synergy_header_id || '')
    normalized.synergy_assignment = getResolvedSynergyAssignmentForColumn(column, grouped) || normalized.synergy_assignment
    normalized.synergy_alt = normalizeHeaderText(normalized.synergy_alt || getSynergyColumnAltText(column))

    return normalized
}

function getSynergyColumnsByAssignment(columns = null) {
    let sourceColumns = Array.isArray(columns) ? columns : getVisibleSynergyColumns()
    let grouped = {}
    sourceColumns.forEach((column) => {
        let assignmentLabel = normalizeHeaderText(column.assignment_label || '')
        if (!assignmentLabel) {
            return
        }
        if (!grouped[assignmentLabel]) {
            grouped[assignmentLabel] = []
        }
        grouped[assignmentLabel].push(column)
    })
    return grouped
}

function getVisibleSynergyAssignmentNames() {
    return Object.keys(getSynergyColumnsByAssignment()).sort((a, b) => a.localeCompare(b))
}

function resolveSynergyAssignmentName(selectedSynergyAssignment, groupedColumns = null) {
    let grouped = groupedColumns || getSynergyColumnsByAssignment()
    let keys = Object.keys(grouped)
    if (keys.length === 0) {
        return ''
    }

    let raw = cleanSynergyAssignmentLabel(selectedSynergyAssignment || '')
    if (!raw) {
        return ''
    }

    if (grouped[raw]) {
        return raw
    }

    let normalizedRaw = normalizeForMatch(raw)
    if (!normalizedRaw) {
        return ''
    }

    for (let i = 0; i < keys.length; i++) {
        if (normalizeForMatch(keys[i]) === normalizedRaw) {
            return keys[i]
        }
    }

    let fuzzy = findBestMatch(raw, keys, (value) => value, 0.7)
    if (fuzzy && fuzzy.item) {
        return String(fuzzy.item)
    }

    return ''
}

function resolveStoredSynergyAssignmentName(selectedSynergyAssignment, groupedColumns = null) {
    let grouped = groupedColumns || getSynergyColumnsByAssignment()
    let keys = Object.keys(grouped)
    if (keys.length === 0) {
        return ''
    }

    let raw = cleanSynergyAssignmentLabel(selectedSynergyAssignment || '')
    if (!raw) {
        return ''
    }

    if (grouped[raw]) {
        return raw
    }

    let normalizedRaw = normalizeForMatch(raw)
    if (!normalizedRaw) {
        return ''
    }

    for (let i = 0; i < keys.length; i++) {
        if (normalizeForMatch(keys[i]) === normalizedRaw) {
            return keys[i]
        }
    }

    return ''
}

function getAssignmentById(assignments, assignId) {
    if (!assignments || assignments.length === 0) {
        return null
    }
    let match = null
    assignments.forEach((assignment) => {
        if (String(assignment.id) === String(assignId)) {
            match = assignment
        }
    })
    return match
}

function getRubrics(assignment) {
    if (!assignment || !assignment.rubric) {
        return []
    }
    let rubrics = []
    assignment.rubric.forEach((r) => {
        rubrics.push({
            id: String(r.id),
            alt_code: r.description,
            alt_text: r.long_description
        })
    })
    return rubrics
}

function getAssignmentUpdatedText(assignment) {
    if (!assignment) {
        return '-'
    }
    let assignmentId = String(assignment.id || '')
    let submissions = assignmentId ? mapperState.submissionsByAssignment[assignmentId] : []
    let mostRecentGradedAt = getMostRecentGradedAtFromSubmissions(submissions)
    let value = mostRecentGradedAt || assignment.updated_at || assignment.due_at || assignment.created_at
    return formatCanvasDateTime(value)
}

function getFetchedAssignmentsForMapper() {
    let fetched = mapperState.assignments.filter((assignment) => {
        let key = String(assignment.id)
        let submissions = mapperState.submissionsByAssignment[key]
        return Array.isArray(submissions) && submissions.length > 0
    })
    fetched.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    return fetched
}

function hasFetchedSubmissionsReady() {
    return getFetchedAssignmentsForMapper().length > 0
}

function hasPasteReadyMappings() {
    let ready = false
    getPasteAllRows().each((_, rowEl) => {
        if (isRowMappingComplete($(rowEl))) {
            ready = true
            return false
        }
    })
    return ready
}

function updatePasteAllButtonState() {
    let button = $('#bsd-paste-all')
    if (button.length === 0) {
        return
    }

    let hasCourse = hasSelectedCanvasCourse()
    let hasFetched = hasCourse && hasFetchedSubmissionsReady()
    let activityActive = !$('#bsd-paste-all-activity').hasClass('bsd-hidden')
    button.prop('disabled', activityActive || !hasFetched || !hasPasteReadyMappings())
}

function hasSelectedCanvasCourse() {
    let selectedCourseId = String($('#bsd-canvas-course-select').val() || mapperState.selectedCanvasCourseId || '').trim()
    if (!selectedCourseId) {
        return false
    }

    if (Array.isArray(mapperState.canvasCourses) && mapperState.canvasCourses.some((course) => String(course.id) === selectedCourseId)) {
        return true
    }

    let selectEl = document.getElementById('bsd-canvas-course-select')
    if (!selectEl || !selectEl.options) {
        return false
    }
    return Array.from(selectEl.options).some((option) => String(option.value) === selectedCourseId)
}

function updateCourseStepUi() {
    let hasCourse = hasSelectedCanvasCourse()
    let hasFetched = hasCourse && hasFetchedSubmissionsReady()
    let hasPasteReady = hasFetched && hasPasteReadyMappings()
    let root = $('#bsd-sidepanel')

    root.toggleClass('bsd-course-unselected', !hasCourse)
    root.toggleClass('bsd-course-selected', hasCourse)
    root.toggleClass('bsd-step-1-active', !hasCourse)
    root.toggleClass('bsd-step-2-active', hasCourse && !hasFetched)
    root.toggleClass('bsd-step-3-active', hasFetched && !hasPasteReady)
    root.toggleClass('bsd-step-4-active', hasPasteReady)
    updatePasteAllButtonState()
}

function updateCopyCanvasAssignmentVisibility() {
    let hasCourse = hasSelectedCanvasCourse()
    let hasFetched = hasCourse && hasFetchedSubmissionsReady()
    let showCopyAssignment = hasFetched && !refreshActionInFlight && !mapperState.canvasAuthRequired
    $('#bsd-assignment-helper').toggleClass('bsd-hidden', !showCopyAssignment)
    updateCopyCanvasAssignmentHelperUi()
}

function updateMapperReadyUi() {
    let hasCourse = hasSelectedCanvasCourse()
    let hasFetched = hasCourse && hasFetchedSubmissionsReady()
    let ready = hasCourse && hasFetched
    let assignmentsLoaded = hasCourse && getCachedAssignmentsForSelectedCourse().length > 0
    let showFetchPrompt = assignmentsLoaded && !hasFetched && !canvasFetchInFlight && !mapperState.canvasAuthRequired

    $('.bsd-sort-controls').toggleClass('bsd-no-submissions', !ready)
    $('.bsd-step-4-controls').toggleClass('bsd-no-submissions', !ready)
    $('#bsd-map-cards').toggleClass('bsd-no-submissions', !ready)
    $('#bsd-no-submissions-callout').toggleClass('bsd-hidden', !showFetchPrompt)
    updateCopyCanvasAssignmentVisibility()
    updatePrimaryRefreshButtonUi()
    updateCourseStepUi()
    updateCanvasAuthRequiredUi()
}

function buildSynergyAssignmentOptions(selectEl, selectedSynergyAssignment) {
    let grouped = getSynergyColumnsByAssignment()
    let assignments = Object.keys(grouped).sort((a, b) => a.localeCompare(b))
    let resolvedSelected = resolveStoredSynergyAssignmentName(selectedSynergyAssignment, grouped)

    selectEl.empty()
    selectEl.append('<option value="">Choose Synergy assignment</option>')
    assignments.forEach((assignmentLabel) => {
        let option = $('<option></option>')
            .attr('value', assignmentLabel)
            .attr('title', assignmentLabel)
            .attr('data-full-label', assignmentLabel)
            .text(truncateText(assignmentLabel, 28))
        if (resolvedSelected && resolvedSelected === assignmentLabel) {
            option.attr('selected', true)
        }
        selectEl.append(option)
    })
}

function buildSynergyAltOptions(selectEl, selectedSynergyAssignment, selectedColIndex) {
    let grouped = getSynergyColumnsByAssignment()
    let resolvedAssignment = resolveStoredSynergyAssignmentName(selectedSynergyAssignment, grouped)
    let columns = []
    if (resolvedAssignment && grouped[resolvedAssignment]) {
        columns = grouped[resolvedAssignment]
    } else if (selectedColIndex) {
        let selectedColumn = getSynergyColumnByIndex(selectedColIndex)
        let columnAssignment = selectedColumn ? resolveStoredSynergyAssignmentName(selectedColumn.assignment_label, grouped) : ''
        if (columnAssignment && grouped[columnAssignment]) {
            columns = grouped[columnAssignment]
        }
    }

    selectEl.empty()
    selectEl.append('<option value="">Choose Synergy ALT</option>')
    columns.forEach((column) => {
        let displayAlt = column.alt_label || column.label || `Column ${column.col_index}`
        let option = $('<option></option>')
            .attr('value', column.col_index)
            .attr('data-alt', displayAlt)
            .attr('data-header-id', String(column.header_id || ''))
            .attr('title', displayAlt)
            .attr('data-full-label', displayAlt)
            .text(truncateText(displayAlt, 28))
        if (String(selectedColIndex) === String(column.col_index)) {
            option.attr('selected', true)
        }
        selectEl.append(option)
    })

    let selected = String(selectedColIndex || '')
    let hasSelected = selectEl.find('option').filter((_, optionEl) => String($(optionEl).val()) === selected).length > 0
    if (selected && !hasSelected) {
        selectEl.append(
            $('<option></option>')
                .attr('value', selected)
                .attr('data-alt', `Column ${selected}`)
                .attr('data-header-id', '')
                .attr('title', `[${selected}] Column ${selected}`)
                .attr('data-full-label', `[${selected}] Column ${selected}`)
                .attr('selected', true)
                .text(`[${selected}] Column ${selected}`)
        )
    }
}

function buildCanvasAssignmentOptions(selectEl, selectedAssignId) {
    let assignments = getFetchedAssignmentsForMapper()
    selectEl.empty()
    selectEl.append('<option value="">Choose Canvas assignment</option>')
    assignments.forEach((assignment) => {
        let key = String(assignment.id)
        let label = String(assignment.name || key)
        let option = $('<option></option>')
            .attr('value', key)
            .attr('title', label)
            .attr('data-full-label', label)
            .text(truncateText(label, 28))
        if (String(selectedAssignId) === key) {
            option.attr('selected', true)
        }
        selectEl.append(option)
    })
}

function buildCanvasAltOptions(selectEl, assignmentId, selectedRubricId) {
    selectEl.empty()
    selectEl.append('<option value="">Choose Canvas ALT</option>')
    if (!assignmentId) {
        return
    }

    let assignment = getAssignmentById(mapperState.assignments, assignmentId)
    if (!assignment) {
        return
    }

    let rubricOptions = getRubrics(assignment)
        .map((rubric) => ({
            rubric,
            optionLabel: getRubricOptionLabel(rubric),
            optionTitle: getRubricMatchText(rubric)
        }))
        .sort((left, right) => {
            let labelCompare = left.optionLabel.localeCompare(right.optionLabel, undefined, { sensitivity: 'base', numeric: true })
            if (labelCompare !== 0) {
                return labelCompare
            }
            return String(left.rubric.id || '').localeCompare(String(right.rubric.id || ''), undefined, { numeric: true })
        })

    rubricOptions.forEach(({ rubric, optionLabel, optionTitle }) => {
        let appliedRule = mapperState.settingsSnapshot
            ? BsdScoreConversion.findMatchingRule(rubric.alt_code, mapperState.settingsSnapshot.config)
            : null
        let conversionLabel = appliedRule ? appliedRule.label : 'Fallback rounding'
        let option = $('<option></option>')
            .attr('value', String(rubric.id))
            .attr('title', `${optionTitle} — Conversion: ${conversionLabel}`)
            .attr('data-full-label', optionLabel)
            .attr('data-conversion-rule', appliedRule ? appliedRule.id : '')
            .text(`${truncateText(optionLabel, 24)} ↦ ${truncateText(conversionLabel, 18)}`)
        if (String(selectedRubricId) === String(rubric.id)) {
            option.attr('selected', true)
        }
        selectEl.append(option)
    })
}

function updateCanvasUpdatedCell(card, assignmentId) {
    let assignment = getAssignmentById(mapperState.assignments, assignmentId)
    card.find('.bsd-canvas-updated').text(getAssignmentUpdatedText(assignment))
}

function getMapperCards() {
    return $('#bsd-map-cards .bsd-map-card')
}

function getCardLastUpdatedTimestamp(card) {
    let assignmentId = getCardCanvasAssignment(card)
    if (!assignmentId) {
        return -1
    }
    let assignment = getAssignmentById(mapperState.assignments, assignmentId)
    if (!assignment) {
        return -1
    }
    let assignmentIdKey = String(assignment.id || '')
    let submissions = assignmentIdKey ? mapperState.submissionsByAssignment[assignmentIdKey] : []
    let mostRecentGradedAt = getMostRecentGradedAtFromSubmissions(submissions)
    let value = mostRecentGradedAt || assignment.updated_at || assignment.due_at || assignment.created_at
    if (!value) {
        return -1
    }
    let parsed = Date.parse(String(value))
    return Number.isNaN(parsed) ? -1 : parsed
}

function compareTextAsc(left, right) {
    return String(left || '').localeCompare(String(right || ''), undefined, {
        numeric: true,
        sensitivity: 'base'
    })
}

function getCardSortStableId(card) {
    return Number(card.attr('data-card-id') || 0)
}

function getCardCanvasAssignmentName(card) {
    let assignmentId = getCardCanvasAssignment(card)
    if (assignmentId) {
        let assignment = getAssignmentById(mapperState.assignments, assignmentId)
        if (assignment && assignment.name) {
            return normalizeHeaderText(assignment.name)
        }
    }

    let selectedLabel = normalizeHeaderText(card.find('.bsd-card-canvas-assign-select option:selected').text())
    if (selectedLabel.toLowerCase() === 'choose canvas assignment') {
        return ''
    }
    return selectedLabel
}

function getCardSynergyAssignmentName(card) {
    return normalizeHeaderText(getCardSynergyAssignment(card))
}

function getSynergyAssignmentOrderMap() {
    let grouped = getSynergyColumnsByAssignment()
    let columns = getVisibleSynergyColumns()
    let order = {}
    columns.forEach((column, idx) => {
        let raw = normalizeHeaderText(column && column.assignment_label ? column.assignment_label : '')
        if (!raw) {
            return
        }
        let resolved = resolveSynergyAssignmentName(raw, grouped) || raw
        if (!Object.prototype.hasOwnProperty.call(order, resolved)) {
            order[resolved] = idx
        }
    })
    return order
}

function getSynergyAssignmentOrderIndex(assignmentName, orderMap) {
    let key = String(assignmentName || '')
    if (!key || !orderMap || !Object.prototype.hasOwnProperty.call(orderMap, key)) {
        return Number.MAX_SAFE_INTEGER
    }
    return Number(orderMap[key])
}

function compareMapperCardsByMethod(aCard, bCard, sortMethod, synergyOrderMap = null) {
    let method = normalizeMapperSortMethod(sortMethod, defaultMapperSortMethod)

    if (method === 'canvas_name_asc') {
        let canvasCompare = compareTextAsc(getCardCanvasAssignmentName(aCard), getCardCanvasAssignmentName(bCard))
        if (canvasCompare !== 0) {
            return canvasCompare
        }
    } else if (method === 'synergy_name_asc') {
        let synergyCompare = compareTextAsc(getCardSynergyAssignmentName(aCard), getCardSynergyAssignmentName(bCard))
        if (synergyCompare !== 0) {
            return synergyCompare
        }
    } else if (method === 'synergy_order_ltr') {
        let aOrder = getSynergyAssignmentOrderIndex(getCardSynergyAssignment(aCard), synergyOrderMap)
        let bOrder = getSynergyAssignmentOrderIndex(getCardSynergyAssignment(bCard), synergyOrderMap)
        if (aOrder !== bOrder) {
            return aOrder - bOrder
        }
    } else {
        let aTime = getCardLastUpdatedTimestamp(aCard)
        let bTime = getCardLastUpdatedTimestamp(bCard)
        if (aTime !== bTime) {
            return bTime - aTime
        }
    }

    let synergyLabelCompare = compareTextAsc(getCardSynergyAssignmentName(aCard), getCardSynergyAssignmentName(bCard))
    if (synergyLabelCompare !== 0) {
        return synergyLabelCompare
    }

    let canvasLabelCompare = compareTextAsc(getCardCanvasAssignmentName(aCard), getCardCanvasAssignmentName(bCard))
    if (canvasLabelCompare !== 0) {
        return canvasLabelCompare
    }

    return getCardSortStableId(aCard) - getCardSortStableId(bCard)
}

function sortMapperCards(sortMethod = mapperState.sortMethod, showStatus = false) {
    let resolvedSortMethod = normalizeMapperSortMethod(sortMethod, mapperState.sortMethod)
    mapperState.sortMethod = resolvedSortMethod
    updateSortControlsFromState()

    let container = $('#bsd-map-cards')
    let cards = container.children('.bsd-map-card').get()
    if (cards.length <= 1) {
        if (showStatus) {
            let noun = cards.length === 1 ? 'tile' : 'tiles'
            setMapperStatus(`Sorted ${cards.length} ${noun} by ${getMapperSortMethodLabel(resolvedSortMethod)}.`)
        }
        return
    }

    let synergyOrderMap = resolvedSortMethod === 'synergy_order_ltr' ? getSynergyAssignmentOrderMap() : null
    cards.sort((a, b) => compareMapperCardsByMethod($(a), $(b), resolvedSortMethod, synergyOrderMap))

    cards.forEach((cardEl) => {
        container.append(cardEl)
    })

    if (showStatus) {
        setMapperStatus(`Sorted ${cards.length} tiles by ${getMapperSortMethodLabel(resolvedSortMethod)}.`)
    }
}

function sortMapperCardsByMostRecentUpdate() {
    sortMapperCards('canvas_recent_desc', false)
}

function getRowsForCard(card) {
    return card.find('.bsd-card-rows .bsd-map-row')
}

function getCardFromRow(row) {
    return row.closest('.bsd-map-card')
}

function getCardSynergyAssignment(card) {
    let select = card.find('.bsd-card-syn-assign-select')
    let raw = String(select.val() || '')
    let grouped = getSynergyColumnsByAssignment()
    let resolved = resolveSynergyAssignmentName(raw, grouped)
    if (resolved && resolved !== raw) {
        select.val(resolved)
    }
    return resolved || raw
}

function getCardCanvasAssignment(card) {
    return String(card.find('.bsd-card-canvas-assign-select').val() || '')
}

function getUsedColIndexesForCard(card) {
    let used = new Set()
    getRowsForCard(card).each((_, rowEl) => {
        let value = String($(rowEl).find('.bsd-syn-alt-select').val() || '')
        if (value) {
            used.add(value)
        }
    })
    return used
}

function getSuggestedCardSeed() {
    let grouped = getSynergyColumnsByAssignment()
    let assignmentNames = Object.keys(grouped).sort((a, b) => a.localeCompare(b))
    if (assignmentNames.length === 0) {
        return {}
    }

    let mapped = new Set()
    getMapperCards().each((_, cardEl) => {
        let assignment = getCardSynergyAssignment($(cardEl))
        if (assignment) {
            mapped.add(assignment)
        }
    })

    let suggestedAssignment = assignmentNames[0]
    for (let i = 0; i < assignmentNames.length; i++) {
        if (!mapped.has(assignmentNames[i])) {
            suggestedAssignment = assignmentNames[i]
            break
        }
    }

    let firstColumn = grouped[suggestedAssignment] && grouped[suggestedAssignment][0]
    let rows = []
    if (firstColumn) {
        rows.push({ col_index: String(firstColumn.col_index) })
    }

    return {
        synergy_assignment: suggestedAssignment,
        rows: rows
    }
}

function getSuggestedRowSeedForCard(card) {
    let synergyAssignment = getCardSynergyAssignment(card)
    let grouped = getSynergyColumnsByAssignment()
    let columns = grouped[synergyAssignment] || []
    if (columns.length === 0) {
        return {}
    }

    let usedColIndexes = getUsedColIndexesForCard(card)
    for (let i = 0; i < columns.length; i++) {
        let colIndex = String(columns[i].col_index)
        if (!usedColIndexes.has(colIndex)) {
            return { col_index: colIndex }
        }
    }

    return { col_index: String(columns[0].col_index) }
}

function normalizeCardSeedData(cardData = {}) {
    let safe = cardData || {}
    let selectedCol = String(safe.col_index || '')
    let selectedColumn = selectedCol ? getSynergyColumnByIndex(selectedCol) : null
    let synergyAssignment = cleanSynergyAssignmentLabel(safe.synergy_assignment || (selectedColumn ? selectedColumn.assignment_label : ''))
    let resolvedAssignment = resolveStoredSynergyAssignmentName(synergyAssignment)
    if (resolvedAssignment) {
        synergyAssignment = resolvedAssignment
    }
    let assignmentId = String(safe.assignment_id || '')
    let rows = []

    if (Array.isArray(safe.rows)) {
        safe.rows.forEach((row) => {
            rows.push({
                col_index: String((row && row.col_index) || ''),
                rubric_id: String((row && row.rubric_id) || ''),
                preserve_blank_target: Boolean(row && row.preserve_blank_target)
            })
        })
    } else if (selectedCol || safe.rubric_id) {
        rows.push({
            col_index: selectedCol,
            rubric_id: String(safe.rubric_id || ''),
            preserve_blank_target: Boolean(safe.preserve_blank_target)
        })
    }

    return {
        synergy_assignment: synergyAssignment,
        assignment_id: assignmentId,
        rows: rows
    }
}

function refreshCardRowSynergyAltOptions(card) {
    let synergyAssignment = getCardSynergyAssignment(card)
    getRowsForCard(card).each((_, rowEl) => {
        let row = $(rowEl)
        let select = row.find('.bsd-syn-alt-select')
        let current = select.val()
        buildSynergyAltOptions(select, synergyAssignment, current)
    })
}

function refreshCardRowCanvasAltOptions(card) {
    let canvasAssignmentId = getCardCanvasAssignment(card)
    getRowsForCard(card).each((_, rowEl) => {
        let row = $(rowEl)
        let select = row.find('.bsd-canvas-alt-select')
        let current = select.val()
        buildCanvasAltOptions(select, canvasAssignmentId, current)
    })
}

function autoMatchCanvasAssignmentForCard(card, force = false) {
    let synergyAssignment = getCardSynergyAssignment(card)
    if (!synergyAssignment) {
        return false
    }

    let canvasAssignSelect = card.find('.bsd-card-canvas-assign-select')
    let currentAssignment = String(canvasAssignSelect.val() || '')
    if (currentAssignment && !force) {
        return false
    }

    let fetchedAssignments = getFetchedAssignmentsForMapper()
    let matched = findBestMatch(
        synergyAssignment,
        fetchedAssignments,
        (assignment) => String(assignment.name || ''),
        assignmentMatchThreshold,
        assignmentSimilarityScore
    )
    if (!matched || !matched.item) {
        return false
    }

    canvasAssignSelect.val(String(matched.item.id))
    return true
}

function autoMatchCanvasAltForRow(row, force = false) {
    let card = getCardFromRow(row)
    let canvasAssignmentId = getCardCanvasAssignment(card)
    if (!canvasAssignmentId) {
        return false
    }

    let canvasAltSelect = row.find('.bsd-canvas-alt-select')
    let currentCanvasAlt = String(canvasAltSelect.val() || '')
    if (currentCanvasAlt && !force) {
        return false
    }

    let selectedSynAltOption = row.find('.bsd-syn-alt-select option:selected')
    let synergyAlt = String(selectedSynAltOption.attr('data-alt') || selectedSynAltOption.text() || '')
    if (!synergyAlt) {
        return false
    }

    let assignment = getAssignmentById(mapperState.assignments, canvasAssignmentId)
    if (!assignment) {
        return false
    }

    let rubrics = getRubrics(assignment)
    let matched = findBestAltMatch(synergyAlt, rubrics, altMatchThreshold)
    if (!matched || !matched.item) {
        return false
    }

    canvasAltSelect.val(String(matched.item.id))
    return true
}

function autoMatchCardRows(card, force = false) {
    let assignmentMatched = autoMatchCanvasAssignmentForCard(card, force)
    let canvasAssignmentId = getCardCanvasAssignment(card)
    updateCanvasUpdatedCell(card, canvasAssignmentId)
    refreshCardRowCanvasAltOptions(card)

    let altMatched = 0
    getRowsForCard(card).each((_, rowEl) => {
        if (autoMatchCanvasAltForRow($(rowEl), force)) {
            altMatched += 1
        }
    })
    updateCardPasteStates(card)

    return {
        assignmentMatched: assignmentMatched,
        altMatchedCount: altMatched
    }
}

function ensureCardRowsForAllVisibleSynergyColumns(card) {
    let synergyAssignment = getCardSynergyAssignment(card)
    if (!synergyAssignment) {
        return
    }

    let grouped = getSynergyColumnsByAssignment()
    let columns = grouped[synergyAssignment] || []
    let usedColIndexes = getUsedColIndexesForCard(card)
    columns.forEach((column) => {
        let colIndex = String(column.col_index)
        if (!usedColIndexes.has(colIndex)) {
            createMapperCardRow(card, { col_index: colIndex })
            usedColIndexes.add(colIndex)
        }
    })
}

function autoMatchAllMappings(force = false, showStatus = true, shouldPersist = true) {
    if (force) {
        let grouped = getSynergyColumnsByAssignment()
        let assignmentNames = Object.keys(grouped).sort((a, b) => a.localeCompare(b))
        let existingAssignments = new Set()
        getMapperCards().each((_, cardEl) => {
            let assignment = getCardSynergyAssignment($(cardEl))
            if (assignment) {
                existingAssignments.add(assignment)
            }
        })

        assignmentNames.forEach((assignmentName) => {
            if (existingAssignments.has(assignmentName)) {
                return
            }
            let firstColumn = grouped[assignmentName] && grouped[assignmentName][0]
            let rows = firstColumn ? [{ col_index: String(firstColumn.col_index) }] : []
            createMapperCard({
                synergy_assignment: assignmentName,
                rows: rows
            })
        })

        getMapperCards().each((_, cardEl) => {
            ensureCardRowsForAllVisibleSynergyColumns($(cardEl))
        })
    }

    let cards = getMapperCards()
    if (cards.length === 0) {
        if (showStatus) {
            setMapperStatus('No mapping cards available to auto-match.', true)
        }
        return
    }

    let assignmentMatches = 0
    let altMatches = 0

    cards.each((_, cardEl) => {
        let matchResult = autoMatchCardRows($(cardEl), force)
        if (matchResult.assignmentMatched) {
            assignmentMatches += 1
        }
        altMatches += matchResult.altMatchedCount
    })
    sortMapperCards(mapperState.sortMethod)

    if (shouldPersist) {
        persistMappingsFromUi()
    }
    if (showStatus) {
        setMapperStatus(`Auto-match complete: ${assignmentMatches} assignment(s), ${altMatches} ALT(s).`)
    }
}

function createMapperCardRow(card, rowData = {}) {
    mappingRowCounter += 1
    let selectedCol = String(rowData.col_index || '')
    let canvasAssignmentId = getCardCanvasAssignment(card)
    let preserveBlankTarget = Boolean(rowData && rowData.preserve_blank_target)

    let row = $(`
        <div class="bsd-map-row" data-row-id="${mappingRowCounter}">
            <div class="bsd-row-field bsd-row-field-synergy">
                <select class="bsd-syn-alt-select"></select>
            </div>
            <div class="bsd-row-field bsd-row-field-canvas">
                <select class="bsd-canvas-alt-select"></select>
            </div>
            <div class="bsd-row-buttons">
                <button class="bsd-row-paste" type="button">Paste</button>
                <button class="bsd-row-remove bsd-x-remove" type="button" title="Remove ALT">x</button>
            </div>
            <span class="bsd-row-status"></span>
        </div>
    `)

    let synAltSelect = row.find('.bsd-syn-alt-select')
    let canvasAltSelect = row.find('.bsd-canvas-alt-select')

    buildSynergyAltOptions(synAltSelect, getCardSynergyAssignment(card), selectedCol)
    if (!synAltSelect.val() && !preserveBlankTarget) {
        let suggestion = getSuggestedRowSeedForCard(card)
        if (suggestion.col_index) {
            synAltSelect.val(String(suggestion.col_index))
        }
    }

    buildCanvasAltOptions(canvasAltSelect, canvasAssignmentId, rowData.rubric_id)

    synAltSelect.on('change', () => {
        clearInlineMappingErrors(card)
        autoMatchCanvasAltForRow(row, false)
        updateCardPasteStates(card)
        rememberManualRowAlignment(row)
        persistMappingsFromUi()
    })

    canvasAltSelect.on('change', () => {
        clearInlineMappingErrors(card)
        updateCardPasteStates(card)
        rememberManualRowAlignment(row)
        persistMappingsFromUi()
    })

    row.find('.bsd-row-remove').on('click', () => {
        clearInlineMappingErrors(card)
        forgetManualRowAlignment(row)
        row.remove()
        if (getRowsForCard(card).length === 0) {
            createMapperCardRow(card, getSuggestedRowSeedForCard(card))
        }
        updateCardPasteStates(card)
        persistMappingsFromUi()
    })

    row.find('.bsd-row-paste').on('click', async () => {
        await pasteSingleRow(row)
    })

    card.find('.bsd-card-rows').append(row)
    autoMatchCanvasAltForRow(row, false)
    updateCardPasteStates(card)
    updateTrackedManualAlignmentKeysForRow(row)
}

function createMapperCard(cardData = {}) {
    mappingCardCounter += 1
    let normalized = normalizeCardSeedData(cardData)

    let card = $(`
        <div class="bsd-map-card" data-card-id="${mappingCardCounter}">
            <div class="bsd-assignment-wrap">
                <div class="bsd-section-head bsd-assignment-head">
                    <div class="bsd-standards-title">Assignment</div>
                    <label class="bsd-card-paste-all-toggle-wrap" title="Unchecked assignments are skipped by Paste All.">
                        <input class="bsd-card-paste-all-toggle" type="checkbox" checked>
                        <span>Include in Paste All</span>
                    </label>
                </div>
                <div class="bsd-card-assignment-row">
                    <div class="bsd-card-assignment-field bsd-card-assignment-field-synergy">
                        <select class="bsd-card-syn-assign-select"></select>
                    </div>
                    <div class="bsd-card-assignment-field bsd-card-assignment-field-canvas">
                        <select class="bsd-card-canvas-assign-select"></select>
                    </div>
                    <div class="bsd-card-assignment-actions">
                        <button class="bsd-card-show-score-table" type="button">Show Score Table</button>
                        <button class="bsd-card-paste" type="button">Paste</button>
                        <button class="bsd-card-remove bsd-x-remove" type="button" title="Remove assignment">x</button>
                    </div>
                </div>
                <div class="bsd-card-assignment-meta-row">
                    <div class="bsd-card-assignment-meta bsd-card-assignment-meta-synergy">
                        <span class="bsd-inline-label">Synergy</span>
                    </div>
                    <div class="bsd-card-assignment-meta bsd-card-assignment-meta-canvas">
                        <span class="bsd-inline-label">Canvas</span>
                        <span class="bsd-card-assignment-meta-sep" aria-hidden="true">|</span>
                        <span class="bsd-inline-label">last graded at:</span>
                        <div class="bsd-canvas-updated">-</div>
                    </div>
                    <div class="bsd-card-assignment-actions bsd-card-assignment-actions-placeholder" aria-hidden="true">
                        <button class="bsd-card-show-score-table" type="button" tabindex="-1">Show Score Table</button>
                        <button class="bsd-card-paste" type="button" tabindex="-1">Paste</button>
                        <button class="bsd-card-remove bsd-x-remove" type="button" tabindex="-1">x</button>
                    </div>
                </div>
            </div>
            <div class="bsd-standards-wrap">
                <div class="bsd-section-head bsd-standards-head">
                    <div class="bsd-standards-title">Standards</div>
                </div>
                <div class="bsd-card-rows"></div>
                <div class="bsd-card-rows-footer">
                    <span class="bsd-inline-label bsd-card-rows-footer-synergy-label">Synergy</span>
                    <span class="bsd-inline-label bsd-card-rows-footer-canvas-label">Canvas</span>
                    <div class="bsd-row-buttons bsd-row-buttons-placeholder" aria-hidden="true">
                        <button class="bsd-row-paste" type="button" tabindex="-1">Paste</button>
                        <button class="bsd-row-remove bsd-x-remove" type="button" tabindex="-1">x</button>
                    </div>
                </div>
            </div>
        </div>
    `)

    $('#bsd-map-cards').append(card)

    let synAssignSelect = card.find('.bsd-card-syn-assign-select')
    let canvasAssignSelect = card.find('.bsd-card-canvas-assign-select')
    let pasteAllToggle = card.find('.bsd-card-paste-all-toggle')

    buildSynergyAssignmentOptions(synAssignSelect, normalized.synergy_assignment)
    buildCanvasAssignmentOptions(canvasAssignSelect, normalized.assignment_id)
    syncCardPasteAllPreferenceFromStorage(card)
    updateCanvasUpdatedCell(card, canvasAssignSelect.val())

    synAssignSelect.on('change', () => {
        clearInlineMappingErrors(card)
        syncCardPasteAllPreferenceFromStorage(card)
        refreshCardRowSynergyAltOptions(card)
        autoMatchCanvasAssignmentForCard(card, false)
        updateCanvasUpdatedCell(card, getCardCanvasAssignment(card))
        refreshCardRowCanvasAltOptions(card)
        getRowsForCard(card).each((_, rowEl) => {
            autoMatchCanvasAltForRow($(rowEl), false)
        })
        updateCardPasteStates(card)
        persistMappingsFromUi()
    })

    canvasAssignSelect.on('change', async () => {
        clearInlineMappingErrors(card)
        let assignmentLabel = getSelectedCanvasAssignmentLabel(canvasAssignSelect)
        if (assignmentLabel) {
            let copied = await copyTextToClipboard(assignmentLabel)
            if (copied) {
                showClipboardCopyTooltip(canvasAssignSelect, 'Copied assignment title')
            }
            if (!copied && !clipboardCopyWarningShown) {
                setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
                clipboardCopyWarningShown = true
            }
        }
        updateCanvasUpdatedCell(card, canvasAssignSelect.val())
        refreshCardRowCanvasAltOptions(card)
        getRowsForCard(card).each((_, rowEl) => {
            autoMatchCanvasAltForRow($(rowEl), false)
        })
        updateCardPasteStates(card)
        rememberManualAssignmentAlignment(card)
        persistMappingsFromUi()
    })

    pasteAllToggle.on('change', () => {
        rememberCardPasteAllPreference(card, pasteAllToggle.prop('checked'))
        updateCourseStepUi()
    })

    card.find('.bsd-card-remove').on('click', () => {
        forgetManualAssignmentAlignment(card)
        card.remove()
        persistMappingsFromUi()
    })

    card.find('.bsd-card-paste').on('click', async () => {
        let rows = getRowsForCard(card)
        if (rows.length === 0) {
            setMapperStatus('No ALT rows found for this assignment.', true)
            return
        }

        let tab = await resolveSynergyTab()
        if (!tab) {
            setMapperStatus('Open a Synergy gradebook tab before pasting.', true)
            return
        }
        mapperState.activeTabId = tab.id
        mapperState.activeTabUrl = tab.url || ''

        for (let i = 0; i < rows.length; i++) {
            await pasteSingleRow($(rows[i]), tab)
        }
    })

    card.find('.bsd-card-show-score-table').on('click', async () => {
        await openScoreTableModalForAssignment(getCardCanvasAssignment(card), card)
    })

    let rowSeeds = normalized.rows
    if (rowSeeds.length === 0) {
        rowSeeds = [getSuggestedRowSeedForCard(card)]
    }

    rowSeeds.forEach((rowSeed) => {
        createMapperCardRow(card, rowSeed)
    })

    autoMatchCardRows(card, false)
    updateCardPasteStates(card)
}

function addMapperCard(cardData = {}) {
    let safeCardData = cardData || {}
    if (Object.keys(safeCardData).length === 0) {
        safeCardData = getSuggestedCardSeed()
    }
    createMapperCard(safeCardData)
}

function buildCardSeedsFromMappings(mappings) {
    if (!Array.isArray(mappings) || mappings.length === 0) {
        return []
    }

    let groupedColumns = getSynergyColumnsByAssignment()
    let grouped = {}
    mappings.forEach((mapping) => {
        let reconciled = reconcileStoredMappingToVisibleColumns(mapping, groupedColumns)
        let colIndex = String(reconciled.col_index || '')
        let column = colIndex ? getSynergyColumnByIndex(colIndex) : null
        let derivedAssignment = cleanSynergyAssignmentLabel(reconciled.synergy_assignment || (column ? column.assignment_label : ''))
        let resolvedAssignment = resolveStoredSynergyAssignmentName(derivedAssignment, groupedColumns)
        if (resolvedAssignment) {
            derivedAssignment = resolvedAssignment
        }
        let groupKey = derivedAssignment || `unassigned_${Object.keys(grouped).length}`

        if (!grouped[groupKey]) {
            grouped[groupKey] = {
                synergy_assignment: derivedAssignment,
                assignment_id: String(reconciled.assignment_id || ''),
                rows: []
            }
        }

        if (!grouped[groupKey].assignment_id && reconciled.assignment_id) {
            grouped[groupKey].assignment_id = String(reconciled.assignment_id)
        }

        let rowExists = grouped[groupKey].rows.some((row) => {
            if (colIndex) {
                return String(row.col_index || '') === colIndex
            }
            return (
                !String(row.col_index || '') &&
                String(row.rubric_id || '') === String(reconciled.rubric_id || '')
            )
        })
        if (rowExists) {
            return
        }

        grouped[groupKey].rows.push({
            col_index: colIndex,
            rubric_id: String(reconciled.rubric_id || ''),
            preserve_blank_target: !colIndex
        })
    })

    let cards = Object.values(grouped)
    cards.sort((a, b) => String(a.synergy_assignment || '').localeCompare(String(b.synergy_assignment || '')))
    return cards
}

function collectMappingsFromUi() {
    let mappings = []
    getMapperCards().each((_, cardEl) => {
        let card = $(cardEl)
        let synergyAssignment = getCardSynergyAssignment(card)
        let canvasAssignmentId = getCardCanvasAssignment(card)

        getRowsForCard(card).each((_, rowEl) => {
            let row = $(rowEl)
            let selectedSynAltOption = row.find('.bsd-syn-alt-select option:selected')
            mappings.push({
                col_index: row.find('.bsd-syn-alt-select').val(),
                synergy_assignment: synergyAssignment,
                synergy_alt: String(selectedSynAltOption.attr('data-alt') || ''),
                synergy_header_id: String(selectedSynAltOption.attr('data-header-id') || ''),
                assignment_id: canvasAssignmentId,
                rubric_id: row.find('.bsd-canvas-alt-select').val()
            })
        })
    })
    return mappings
}

function persistMappingsToStorage(mappings, includePairStore = true) {
    let normalized = normalizeMappingsArray(mappings)
    if (JSON.stringify(mapperState.mappings) !== JSON.stringify(normalized)) {
        invalidateOpenScoreTablePreview('Mappings changed. Close and reopen the score table to refresh the preview.', true)
    }
    mapperState.mappings = normalized

    let payload = {
        [mapperStorageKey]: normalized
    }
    let pairKey = getActiveSynergyCanvasPairKey()
    if (includePairStore && pairKey) {
        setStoredMappingsForPairKey(pairKey, normalized)
        payload[mapperMappingsByPairStorageKey] = mapperState.mappingsByPair
    }

    suppressNextMappingsRefresh = true
    chrome.storage.local.set(payload)
}

function persistMappingsFromUi() {
    let mappings = collectMappingsFromUi()
    persistMappingsToStorage(mappings, true)
}

function clearMapperMappings(showStatus = true, options = {}) {
    invalidateOpenScoreTablePreview('Mappings changed. Close and reopen the score table to refresh the preview.', true)
    $('#bsd-map-cards').html('')
    mapperState.mappings = []
    let clearPairStore = options && options.clearPairStore === true
    let payload = { [mapperStorageKey]: [] }
    if (clearPairStore) {
        let pairKey = getActiveSynergyCanvasPairKey()
        if (pairKey) {
            let byPair = ensurePlainObject(mapperState.mappingsByPair)
            delete byPair[pairKey]
            mapperState.mappingsByPair = byPair
            payload[mapperMappingsByPairStorageKey] = mapperState.mappingsByPair
        }
    }
    suppressNextMappingsRefresh = true
    chrome.storage.local.set(payload)
    if (showStatus) {
        setMapperStatus('Mappings cleared. Click Add Assignment or Auto-Match.')
    }
}

function getMappingFromRow(row) {
    let selectedSynAltOption = row.find('.bsd-syn-alt-select option:selected')
    let card = getCardFromRow(row)
    return {
        col_index: row.find('.bsd-syn-alt-select').val(),
        synergy_assignment: getCardSynergyAssignment(card),
        synergy_alt: String(selectedSynAltOption.attr('data-alt') || ''),
        synergy_header_id: String(selectedSynAltOption.attr('data-header-id') || ''),
        assignment_id: getCardCanvasAssignment(card),
        rubric_id: row.find('.bsd-canvas-alt-select').val()
    }
}

function selectHasOptionValue(selectEl, value) {
    let wanted = String(value || '')
    if (!wanted) {
        return false
    }
    return selectEl.find('option').filter((_, optionEl) => String($(optionEl).val()) === wanted).length > 0
}

function getTrackedManualAlignmentKeysForRow(row, mapping = null) {
    let trackedRowKey = String(row.attr('data-manual-row-key') || '')
    let trackedLegacyRowKey = String(row.attr('data-manual-legacy-key') || '')
    if (trackedRowKey || trackedLegacyRowKey) {
        return {
            rowKey: trackedRowKey,
            legacyRowKey: trackedLegacyRowKey
        }
    }

    let currentMapping = mapping || getMappingFromRow(row)
    return {
        rowKey: getManualRowAlignmentKey(
            currentMapping.synergy_assignment,
            '',
            currentMapping.synergy_alt,
            currentMapping.synergy_header_id
        ),
        legacyRowKey: getLegacyManualRowAlignmentKey(currentMapping.synergy_assignment, currentMapping.col_index)
    }
}

function updateTrackedManualAlignmentKeysForRow(row, mapping = null) {
    let currentMapping = mapping || getMappingFromRow(row)
    let rowKey = getManualRowAlignmentKey(
        currentMapping.synergy_assignment,
        '',
        currentMapping.synergy_alt,
        currentMapping.synergy_header_id
    )
    let legacyRowKey = getLegacyManualRowAlignmentKey(currentMapping.synergy_assignment, currentMapping.col_index)

    if (rowKey) {
        row.attr('data-manual-row-key', rowKey)
    } else {
        row.removeAttr('data-manual-row-key')
    }

    if (legacyRowKey) {
        row.attr('data-manual-legacy-key', legacyRowKey)
    } else {
        row.removeAttr('data-manual-legacy-key')
    }

    return {
        rowKey,
        legacyRowKey
    }
}

function clearTrackedManualAlignmentKeysForRow(row) {
    row.removeAttr('data-manual-row-key')
    row.removeAttr('data-manual-legacy-key')
}

function getManualAlignmentDataForCurrentPair() {
    return getStoredManualAlignmentsForPairKey(getActiveSynergyCanvasPairKey())
}

function persistManualAlignmentDataForCurrentPair(manualSet) {
    let pairKey = getActiveSynergyCanvasPairKey()
    if (!pairKey) {
        return
    }
    setStoredManualAlignmentsForPairKey(pairKey, manualSet)
    chrome.storage.local.set({
        [manualAlignmentsByPairStorageKey]: mapperState.manualAlignmentsByPair
    })
}

function rememberManualAssignmentAlignment(card) {
    let synergyAssignment = getCardSynergyAssignment(card)
    let synergyKey = getManualSynergyAssignmentKey(synergyAssignment)
    if (!synergyKey) {
        return
    }

    let assignmentId = String(getCardCanvasAssignment(card) || '')
    let manualSet = getManualAlignmentDataForCurrentPair()
    if (assignmentId) {
        manualSet.assignmentBySynergy[synergyKey] = assignmentId
    } else {
        delete manualSet.assignmentBySynergy[synergyKey]
    }

    // When assignment changes, prune stale row overrides tied to other assignment IDs.
    Object.keys(manualSet.rowBySynergyCol).forEach((rowKey) => {
        if (!rowKey.startsWith(`${synergyKey}::`)) {
            return
        }
        let rowOverride = manualSet.rowBySynergyCol[rowKey]
        let rowAssignmentId = String(rowOverride && rowOverride.assignment_id ? rowOverride.assignment_id : '')
        if (!assignmentId || rowAssignmentId !== assignmentId) {
            delete manualSet.rowBySynergyCol[rowKey]
        }
    })

    persistManualAlignmentDataForCurrentPair(manualSet)
}

function rememberManualRowAlignment(row) {
    let mapping = getMappingFromRow(row)
    let synergyKey = getManualSynergyAssignmentKey(mapping.synergy_assignment)
    let colIndex = String(mapping.col_index || '')
    let previousKeys = getTrackedManualAlignmentKeysForRow(row, mapping)
    let rowKey = getManualRowAlignmentKey(mapping.synergy_assignment, '', mapping.synergy_alt, mapping.synergy_header_id)
    let legacyRowKey = getLegacyManualRowAlignmentKey(mapping.synergy_assignment, colIndex)
    if (!synergyKey) {
        return
    }

    let manualSet = getManualAlignmentDataForCurrentPair()
    let assignmentId = String(mapping.assignment_id || '')
    let rubricId = String(mapping.rubric_id || '')

    ;[previousKeys.rowKey, previousKeys.legacyRowKey, legacyRowKey]
        .filter(Boolean)
        .forEach((key) => {
            delete manualSet.rowBySynergyCol[key]
        })

    if (assignmentId) {
        manualSet.assignmentBySynergy[synergyKey] = assignmentId
    }

    if (assignmentId && rubricId && rowKey) {
        manualSet.rowBySynergyCol[rowKey] = {
            col_index: colIndex,
            synergy_assignment: String(mapping.synergy_assignment || ''),
            synergy_alt: String(mapping.synergy_alt || ''),
            synergy_header_id: String(mapping.synergy_header_id || ''),
            assignment_id: assignmentId,
            rubric_id: rubricId
        }
    }

    persistManualAlignmentDataForCurrentPair(manualSet)
    updateTrackedManualAlignmentKeysForRow(row, mapping)
}

function forgetManualRowAlignment(row) {
    let mapping = getMappingFromRow(row)
    let previousKeys = getTrackedManualAlignmentKeysForRow(row, mapping)
    let currentRowKey = getManualRowAlignmentKey(
        mapping.synergy_assignment,
        '',
        mapping.synergy_alt,
        mapping.synergy_header_id
    )
    let currentLegacyRowKey = getLegacyManualRowAlignmentKey(mapping.synergy_assignment, mapping.col_index)
    let keysToDelete = [previousKeys.rowKey, previousKeys.legacyRowKey, currentRowKey, currentLegacyRowKey]
        .filter(Boolean)
    if (keysToDelete.length === 0) {
        return
    }

    let manualSet = getManualAlignmentDataForCurrentPair()
    keysToDelete.forEach((key) => {
        delete manualSet.rowBySynergyCol[key]
    })
    persistManualAlignmentDataForCurrentPair(manualSet)
    clearTrackedManualAlignmentKeysForRow(row)
}

function forgetManualAssignmentAlignment(card) {
    let synergyKey = getManualSynergyAssignmentKey(getCardSynergyAssignment(card))
    if (!synergyKey) {
        return
    }

    let manualSet = getManualAlignmentDataForCurrentPair()
    delete manualSet.assignmentBySynergy[synergyKey]
    Object.keys(manualSet.rowBySynergyCol).forEach((rowKey) => {
        if (rowKey.startsWith(`${synergyKey}::`)) {
            delete manualSet.rowBySynergyCol[rowKey]
        }
    })
    persistManualAlignmentDataForCurrentPair(manualSet)
}

function applyStoredManualAlignmentsForCurrentPair(shouldPersistMappings = false) {
    let pairKey = getActiveSynergyCanvasPairKey()
    if (!pairKey) {
        return { assignmentCount: 0, rowCount: 0 }
    }

    let manualSet = getStoredManualAlignmentsForPairKey(pairKey)
    let assignmentOverrides = ensurePlainObject(manualSet.assignmentBySynergy)
    let rowOverrides = ensurePlainObject(manualSet.rowBySynergyCol)
    if (Object.keys(assignmentOverrides).length === 0 && Object.keys(rowOverrides).length === 0) {
        return { assignmentCount: 0, rowCount: 0 }
    }

    let assignmentCount = 0
    let rowCount = 0

    getMapperCards().each((_, cardEl) => {
        let card = $(cardEl)
        let synergyKey = getManualSynergyAssignmentKey(getCardSynergyAssignment(card))
        if (!synergyKey) {
            return
        }

        let canvasAssignSelect = card.find('.bsd-card-canvas-assign-select')
        let wantedAssignmentId = String(assignmentOverrides[synergyKey] || '')

        let rowOverrideList = Object.values(rowOverrides).filter((rowOverride) => {
            let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
            let overrideKey = getManualSynergyAssignmentKey(override.synergy_assignment)
            return overrideKey === synergyKey
        })
        let resolvedRowOverrideList = rowOverrideList
            .map((rowOverride) => {
                let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
                let resolvedOverride = reconcileStoredMappingToVisibleColumns(override)
                let colIndex = String(resolvedOverride.col_index || '')
                let rubricId = String(override.rubric_id || resolvedOverride.rubric_id || '')
                let assignmentId = String(override.assignment_id || resolvedOverride.assignment_id || '')
                if (!colIndex || !rubricId) {
                    return null
                }
                return {
                    ...override,
                    ...resolvedOverride,
                    col_index: colIndex,
                    rubric_id: rubricId,
                    assignment_id: assignmentId
                }
            })
            .filter(Boolean)

        if (wantedAssignmentId && resolvedRowOverrideList.length > 0) {
            let hasMatchingOverride = resolvedRowOverrideList.some((rowOverride) => {
                let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
                return String(override.assignment_id || '') === wantedAssignmentId
            })
            if (!hasMatchingOverride) {
                wantedAssignmentId = ''
            }
        }
        if (!wantedAssignmentId && resolvedRowOverrideList.length > 0) {
            let counts = {}
            resolvedRowOverrideList.forEach((rowOverride) => {
                let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
                let assignmentId = String(override.assignment_id || '')
                if (!assignmentId) {
                    return
                }
                counts[assignmentId] = Number(counts[assignmentId] || 0) + 1
            })
            wantedAssignmentId = Object.keys(counts).sort((a, b) => Number(counts[b]) - Number(counts[a]))[0] || ''
        }
        if (wantedAssignmentId) {
            resolvedRowOverrideList = resolvedRowOverrideList.filter((rowOverride) => {
                let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
                return String(override.assignment_id || '') === wantedAssignmentId
            })
        }
        if (
            wantedAssignmentId &&
            selectHasOptionValue(canvasAssignSelect, wantedAssignmentId) &&
            String(canvasAssignSelect.val() || '') !== wantedAssignmentId
        ) {
            canvasAssignSelect.val(wantedAssignmentId)
            updateCanvasUpdatedCell(card, wantedAssignmentId)
            refreshCardRowCanvasAltOptions(card)
            assignmentCount += 1
        }

        resolvedRowOverrideList.forEach((rowOverride) => {
            let override = rowOverride && typeof rowOverride === 'object' ? rowOverride : {}
            let colIndex = String(override.col_index || '')
            let rubricId = String(override.rubric_id || '')
            if (!colIndex || !rubricId) {
                return
            }

            let row = getRowsForCard(card).filter((_, rowEl) => {
                return String($(rowEl).find('.bsd-syn-alt-select').val() || '') === colIndex
            }).first()
            if (row.length === 0) {
                createMapperCardRow(card, { col_index: colIndex })
                row = getRowsForCard(card).filter((_, rowEl) => {
                    return String($(rowEl).find('.bsd-syn-alt-select').val() || '') === colIndex
                }).first()
            }
            if (row.length === 0) {
                return
            }

            let rowCanvasAltSelect = row.find('.bsd-canvas-alt-select')
            if (
                selectHasOptionValue(rowCanvasAltSelect, rubricId) &&
                String(rowCanvasAltSelect.val() || '') !== rubricId
            ) {
                rowCanvasAltSelect.val(rubricId)
                rowCount += 1
            }
        })

        updateCardPasteStates(card)
    })

    if (shouldPersistMappings) {
        persistMappingsFromUi()
    }
    return { assignmentCount, rowCount }
}

function clearInlineMappingErrors(card) {
    if (!card || card.length === 0) {
        return
    }
    card.find('.bsd-inline-error').remove()
    card.find('.bsd-input-error').removeClass('bsd-input-error')
}

function showInlineMappingError(inputEl, text) {
    let input = $(inputEl)
    if (input.length === 0) {
        return
    }

    input.addClass('bsd-input-error')
    let container = input.closest('.bsd-row-field, .bsd-meta-field, .bsd-card-assignment-field')
    if (container.length === 0) {
        input.after(`<div class="bsd-inline-error">${text}</div>`)
        return
    }

    container.find('.bsd-inline-error').remove()
    container.append(`<div class="bsd-inline-error">${text}</div>`)
}

function isRowMappingComplete(row) {
    let mapping = getMappingFromRow(row)
    return Boolean(mapping.col_index && mapping.assignment_id && mapping.rubric_id)
}

function isRowTargetUnmatched(row) {
    let mapping = getMappingFromRow(row)
    return Boolean(mapping.col_index && mapping.assignment_id && !mapping.rubric_id)
}

function updateRowMatchHighlight(row) {
    row.toggleClass('bsd-row-unmatched-target', isRowTargetUnmatched(row))
}

function updateCardMatchHighlight(card) {
    let hasUnmatchedTargets = false
    getRowsForCard(card).each((_, rowEl) => {
        if (isRowTargetUnmatched($(rowEl))) {
            hasUnmatchedTargets = true
            return false
        }
    })
    card.toggleClass('bsd-card-unmatched-target', hasUnmatchedTargets)
}

function getCardMappingState(card) {
    let hasCardAssignment = Boolean(getCardCanvasAssignment(card))
    let hasAnyRowSelections = false
    let rows = getRowsForCard(card)
    let complete = hasCardAssignment && rows.length > 0

    rows.each((_, rowEl) => {
        let row = $(rowEl)
        let mapping = getMappingFromRow(row)
        if (mapping.col_index || mapping.rubric_id) {
            hasAnyRowSelections = true
        }
        if (!isRowMappingComplete(row)) {
            complete = false
        }
    })

    let hasAnyMappedInput = hasCardAssignment || hasAnyRowSelections
    return {
        complete: complete,
        incomplete: hasAnyMappedInput && !complete
    }
}

function updateRowPasteButtonState(row) {
    let complete = isRowMappingComplete(row)
    row.find('.bsd-row-paste').prop('disabled', !complete)
}

function updateCardPasteButtonState(card) {
    let complete = Boolean(getCardCanvasAssignment(card))
    if (complete) {
        getRowsForCard(card).each((_, rowEl) => {
            if (!isRowMappingComplete($(rowEl))) {
                complete = false
                return false
            }
        })
    }
    card.find('.bsd-card-paste').prop('disabled', !complete)
}

function updateCardPasteStates(card) {
    if (!card || card.length === 0) {
        return
    }
    getRowsForCard(card).each((_, rowEl) => {
        let row = $(rowEl)
        updateRowPasteButtonState(row)
        updateRowMatchHighlight(row)
    })
    updateCardPasteButtonState(card)
    updateCardScoreTableButtonState(card)
    updateCardMatchHighlight(card)
    let mappingState = getCardMappingState(card)
    card.toggleClass('bsd-card-ready', mappingState.complete)
    card.toggleClass('bsd-card-incomplete', mappingState.incomplete)
    updateCourseStepUi()
}

async function pasteSingleRow(row, resolvedTab = null) {
    let status = row.find('.bsd-row-status')
    let mapping = getMappingFromRow(row)
    let card = getCardFromRow(row)

    if (!mapping.col_index || !mapping.assignment_id || !mapping.rubric_id) {
        clearInlineMappingErrors(card)
        let missingInput = null
        if (!mapping.assignment_id) {
            missingInput = card.find('.bsd-card-canvas-assign-select')
        } else if (!mapping.col_index) {
            missingInput = row.find('.bsd-syn-alt-select')
        } else if (!mapping.rubric_id) {
            missingInput = row.find('.bsd-canvas-alt-select')
        }
        showInlineMappingError(missingInput, 'Error: Mapping is incomplete.')
        status.text('')
        updateCardPasteStates(card)
        return
    }

    try {
        clearInlineMappingErrors(card)
        let tab = resolvedTab
        if (!tab) {
            tab = await resolveSynergyTab()
        }
        if (!tab) {
            throw new Error('Open a Synergy gradebook tab before pasting.')
        }
        mapperState.activeTabId = tab.id
        mapperState.activeTabUrl = tab.url || ''

        status.css('color', '#b4f7fe').text('Pasting...')
        let result = await requestSynergyPaste(tab.id, mapping)
        status.css('color', '#b4f7fe').text(formatPasteResultSummary(result))
        return result
    } catch (e) {
        status.css('color', '#f9b1b1').text(`Error: ${e.message}`)
        return null
    }
}

async function pasteAllMappings() {
    let rows = getPasteAllRows()
    if (rows.length === 0) {
        let message = $('#bsd-map-cards .bsd-map-row').length > 0
            ? 'All assignments are excluded from Paste All.'
            : 'No mapping rows to paste.'
        setMapperStatus(message, true)
        showPasteAllToast(message, true)
        return
    }

    let tab = await resolveSynergyTab()
    if (!tab) {
        setMapperStatus('Open a Synergy gradebook tab before pasting.', true)
        showPasteAllToast('Open Synergy gradebook to paste.', true)
        return
    }
    mapperState.activeTabId = tab.id
    mapperState.activeTabUrl = tab.url || ''

    setMapperStatus(`Pasting ${rows.length} mapping row(s)...`)
    setPasteAllActivity(true, `Pasting ${rows.length} rows...`)
    let successCount = 0
    let errorCount = 0
    let totals = { pushed: 0, matched: 0 }

    try {
        for (let i = 0; i < rows.length; i++) {
            let row = $(rows[i])
            let result = await pasteSingleRow(row, tab)
            if (result) {
                successCount += 1
                ;['pushed', 'matched', 'skipped_identical', 'user_skipped', 'synthetic_missing', 'invalid_value', 'ambiguous_id', 'blank_student_ids', 'failed_injection'].forEach((key) => {
                    totals[key] = Number(totals[key] || 0) + Number(result[key] || 0)
                })
            } else {
                errorCount += 1
            }
        }
    } catch (e) {
        setMapperStatus(`Paste run failed: ${e.message}`, true)
        showPasteAllToast('Paste failed. Check row statuses.', true, 3000)
        return
    } finally {
        setPasteAllActivity(false)
    }

    let aggregateStatus = formatPasteResultSummary(totals, 'Paste run complete')
    if (errorCount > 0) {
        aggregateStatus += `, ${errorCount} mapping failed`
        setMapperStatus(aggregateStatus, true)
        showPasteAllToast(`Paste complete: ${successCount}/${rows.length} succeeded`, true, 2800)
    } else {
        setMapperStatus(aggregateStatus)
        showPasteAllToast(`Paste successful: ${successCount}/${rows.length} rows`, false, 2200)
    }
}

function renderMappingsFromState() {
    $('#bsd-map-cards').html('')
    mappingCardCounter = 0
    mappingRowCounter = 0

    let seeds = buildCardSeedsFromMappings(mapperState.mappings)
    if (seeds.length === 0) {
        addMapperCard({})
    } else {
        seeds.forEach((seed) => addMapperCard(seed))
    }
    sortMapperCards(mapperState.sortMethod)
}

async function refreshMapperPanel(showStatus = true) {
    if (refreshInFlight) {
        return false
    }
    refreshInFlight = true

    try {
        let tab = await resolveSynergyTab()
        if (!tab) {
            setMapperStatus('Activate a Synergy gradebook tab to use the mapper.', true)
            $('#bsd-map-cards').html('')
            await loadMapperStateFromStorage()
            updateSortControlsFromState()
            return false
        }

        mapperState.activeTabId = tab.id
        mapperState.activeTabUrl = tab.url || ''

        await loadMapperStateFromStorage()
        updateSortControlsFromState()

        let context = await requestSynergyMapperContext(tab.id)
        mapperState.columns = Array.isArray(context.columns) ? context.columns : []
        mapperState.synergyStudentIds = Array.isArray(context.studentIds)
            ? context.studentIds.map((id) => normalizeSynergyId(id)).filter(Boolean)
            : []
        updateSynergyCourseContextFromResponse(context)
        let restoredCanvasCourse = restoreConfiguredCanvasCourseFromState()
        mapperState.viewMode = context.viewMode || 'view_by_assignment'
        syncMappingsFromCurrentPair()

        if (restoredCanvasCourse) {
            renderCanvasCourseOptions()
            renderCanvasAssignmentSummary()
        }

        renderMappingsFromState()
        autoMatchAllMappings(false, false, false)
        let appliedManual = applyStoredManualAlignmentsForCurrentPair(false)
        if ((appliedManual.assignmentCount + appliedManual.rowCount) > 0) {
            persistMappingsFromUi()
        }

        if (showStatus) {
            let fetchedCount = getFetchedAssignmentsForMapper().length
            if (fetchedCount === 0) {
                setMapperStatus('No fetched Canvas assignments found. Load Canvas courses, select a course, then click "Fetch Canvas Scores".', true)
            } else if (mapperState.columns.length === 0) {
                setMapperStatus('Synergy columns not detected yet. Refresh gradebook and click Refresh Data.', true)
            } else {
                setMapperStatus(`Loaded ${fetchedCount} fetched Canvas assignment(s) and ${mapperState.columns.length} Synergy column(s).`)
            }
        }
        return true
    } catch (e) {
        setMapperStatus(`Mapper refresh failed: ${e.message}`, true)
        return false
    } finally {
        refreshInFlight = false
    }
}

function didSynergyCourseContextChange(previousKey, previousDisplay) {
    let prevKey = String(previousKey || '')
    let nextKey = String(mapperState.synergyCourseKey || '')
    if (prevKey || nextKey) {
        return prevKey !== nextKey
    }

    let prevDisplay = normalizeSynergyCourseDisplay(previousDisplay || '')
    let nextDisplay = normalizeSynergyCourseDisplay(mapperState.synergyCourseDisplay || '')
    return prevDisplay !== nextDisplay
}

async function runRefreshWorkflow() {
    if (canvasFetchInFlight) {
        setMapperStatus('Canvas fetch is in progress. Stop fetch before running Refresh.', true)
        return
    }

    let previousSynergyCourseKey = String(mapperState.synergyCourseKey || '')
    let previousSynergyCourseDisplay = String(mapperState.synergyCourseDisplay || '')

    setMapperStatus('Refreshing Synergy context and checking Canvas updates...')
    let refreshed = await refreshMapperPanel(false)
    if (!refreshed) {
        return
    }

    if (
        didSynergyCourseContextChange(previousSynergyCourseKey, previousSynergyCourseDisplay) &&
        !getStoredCanvasCourseMatchForCurrentSynergyCourse()
    ) {
        await loadCanvasCourses(false, { resetSelectedCourse: true })
    }

    let assignmentNames = Object.keys(getSynergyColumnsByAssignment())
    if (assignmentNames.length === 0) {
        setMapperStatus('Synergy columns not detected yet. Refresh gradebook and click Refresh again.', true)
        return
    }

    // Grade changes can update submission graded_at without changing assignment.updated_at.
    await fetchCanvasScoresAndAutoMatch({ forceAssignmentsRefresh: true })
}

async function fetchCanvasScoresAndAutoMatch(options = {}) {
    if (canvasFetchInFlight) {
        setMapperStatus('Canvas fetch is already in progress.', true)
        return
    }
    if (!hasSelectedCanvasCourse()) {
        setMapperStatus('Select a Canvas course first.', true)
        return
    }

    let forceAssignmentsRefresh = options.forceAssignmentsRefresh === true

    suppressLocalRefreshEvents = true
    try {
        clearMapperMappings(false, { clearPairStore: true })
        let fetchResult = await fetchAllCanvasDataForCourse(mapperState.selectedCanvasCourseId, {
            manageLoading: true,
            forceAssignmentsRefresh: forceAssignmentsRefresh
        })

        if (!fetchResult) {
            return
        }

        await refreshMapperPanel(false)
        autoMatchAllMappings(true, true, true)
        let appliedManual = applyStoredManualAlignmentsForCurrentPair(true)
        if ((appliedManual.assignmentCount + appliedManual.rowCount) > 0) {
            setMapperStatus(
                `Auto-match complete. Re-applied ${appliedManual.assignmentCount} manual assignment and ${appliedManual.rowCount} manual target alignment(s).`
            )
        }
    } finally {
        suppressLocalRefreshEvents = false
    }
}

function setInstructionHoverStep(stepNumber = 0) {
    let root = $('#bsd-sidepanel')
    root.removeClass('bsd-hover-step-1 bsd-hover-step-2 bsd-hover-step-3 bsd-hover-step-4')
    if (stepNumber >= 1 && stepNumber <= 4) {
        root.addClass(`bsd-hover-step-${stepNumber}`)
    }
}

function wireInstructionHoverUi() {
    ;[1, 2, 3, 4].forEach((step) => {
        let selector = `#bsd-step-title-${step}`
        $(selector).on('mouseenter', () => setInstructionHoverStep(step))
        $(selector).on('mouseleave', () => setInstructionHoverStep(0))
    })
}

function wireUiEvents() {
    $('#bsd-load-canvas-courses').on('click', async () => {
        await loadCanvasCourses(true)
    })

    $('#bsd-canvas-course-select').on('change', async () => {
        await onCanvasCourseSelectionChanged(false)
    })

    $('#bsd-refresh-data').on('click', async () => {
        if (refreshActionInFlight) {
            return
        }

        let hasFetched = hasFetchedSubmissionsReady()
        setRefreshActivity(true, hasFetched ? 'Refreshing...' : 'Fetching...')
        try {
            if (hasFetched) {
                await runRefreshWorkflow()
                return
            }
            await fetchCanvasScoresAndAutoMatch()
        } finally {
            setRefreshActivity(false)
        }
    })

    $('#bsd-sort-method').on('change', () => {
        persistSortMethodFromUi()
    })

    $('#bsd-apply-sort').on('click', () => {
        persistSortMethodFromUi()
        sortMapperCards(mapperState.sortMethod, true)
    })

    $('#bsd-toggle-assignment-helper').on('click', function () {
        if ($(this).prop('disabled')) {
            return
        }
        mapperState.assignmentHelperExpanded = !mapperState.assignmentHelperExpanded
        updateCopyCanvasAssignmentHelperUi()
    })

    $('#bsd-copy-canvas-assignment').on('change', async () => {
        let select = $('#bsd-copy-canvas-assignment')
        let assignmentId = String(select.val() || '')
        if (!assignmentId) {
            return
        }

        mapperState.copiedCanvasAssignmentId = assignmentId
        renderCopyCanvasAssignmentDetails()

        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), assignmentId)
        let assignmentLabel = normalizeHeaderText(assignment && assignment.name ? assignment.name : '')
        if (!assignmentLabel) {
            assignmentLabel = getSelectedCanvasAssignmentLabel(select)
        }

        let copied = await copyTextToClipboard(assignmentLabel)
        if (copied) {
            showClipboardCopyTooltip(select, 'Copied assignment title')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }

        select.val('')
    })

    $('#bsd-copy-canvas-assignment-show-score-table').on('click', async function () {
        let button = $(this)
        if (button.prop('disabled') || button.attr('aria-disabled') === 'true') {
            return
        }

        let returnFocusEl = this
        button.attr('aria-disabled', 'true').text('Loading Score Table...')
        try {
            await openScoreTableModalForAssignmentHelper(
                mapperState.copiedCanvasAssignmentId,
                returnFocusEl
            )
        } finally {
            button.removeAttr('aria-disabled').text('Show Score Table')
            renderCopyCanvasAssignmentDetails()
        }
    })

    $('#bsd-copy-canvas-assignment-copy-due-date').on('click', async function () {
        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), mapperState.copiedCanvasAssignmentId)
        let shortDueDate = getCanvasShortDate(assignment && assignment.due_at)
        if (!shortDueDate) {
            return
        }

        let copied = await copyTextToClipboard(shortDueDate)
        if (copied) {
            showClipboardCopyTooltip(this, 'Copied due date')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }
    })

    $('#bsd-copy-canvas-assignment-copy-name').on('click', async function () {
        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), mapperState.copiedCanvasAssignmentId)
        let assignmentLabel = getCanvasAssignmentLinkLabel(assignment)
        if (!assignmentLabel) {
            return
        }

        let copied = await copyTextToClipboard(assignmentLabel)
        if (copied) {
            showClipboardCopyTooltip(this, 'Copied assign name')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }
    })

    $('#bsd-copy-canvas-assignment-copy-assign-date').on('click', async function () {
        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), mapperState.copiedCanvasAssignmentId)
        let shortAssignDate = getCanvasShortDate(assignment && assignment.created_at)
        if (!shortAssignDate) {
            return
        }

        let copied = await copyTextToClipboard(shortAssignDate)
        if (copied) {
            showClipboardCopyTooltip(this, 'Copied assign date')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }
    })

    $('#bsd-copy-canvas-assignment-copy-url').on('click', async function () {
        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), mapperState.copiedCanvasAssignmentId)
        let assignmentUrl = getCanvasAssignmentUrl(assignment)
        if (!assignmentUrl) {
            return
        }

        let copied = await copyTextToClipboard(assignmentUrl)
        if (copied) {
            showClipboardCopyTooltip(this, 'Copied assignment URL')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }
    })

    $('#bsd-copy-canvas-assignment-copy-formatted-link').on('click', async function () {
        let assignment = getAssignmentById(getCachedAssignmentsForSelectedCourse(), mapperState.copiedCanvasAssignmentId)
        let linkParts = getCanvasAssignmentFormattedLinkParts(assignment)
        if (!linkParts) {
            return
        }

        let copied = await copyHtmlToClipboard(linkParts.html, linkParts.text)
        if (copied) {
            showClipboardCopyTooltip(this, 'Copied formatted link')
        } else if (!clipboardCopyWarningShown) {
            setMapperStatus('Could not copy assignment text to clipboard. Check browser clipboard permissions.', true)
            clipboardCopyWarningShown = true
        }
    })

    $('#bsd-score-table-close').on('click', () => {
        closeScoreTableModal()
    })

    $('#bsd-score-table-modal .bsd-score-table-backdrop').on('click', () => {
        closeScoreTableModal()
    })

    $('#bsd-score-table-search').on('input', () => {
        applyScoreTableSearchFilter()
    })

    $('#bsd-score-table thead').on('click', '.bsd-score-table-sort', function () {
        let sortKey = String($(this).attr('data-sort-key') || '')
        if (!sortKey) {
            return
        }

        if (scoreTableState.sortKey === sortKey) {
            scoreTableState.sortDirection = scoreTableState.sortDirection === 'desc' ? 'asc' : 'desc'
        } else {
            scoreTableState.sortKey = sortKey
            scoreTableState.sortDirection = 'asc'
        }
        renderScoreTableModalTable()
    })

    $(document).on('keydown', (event) => {
        if (event.key === 'Escape' && !$('#bsd-score-table-modal').hasClass('bsd-hidden')) {
            closeScoreTableModal()
        }
    })

    $('#bsd-paste-all').on('click', async () => {
        await pasteAllMappings()
    })

    $('#bsd-open-options').on('click', () => {
        chrome.runtime.openOptionsPage()
    })

    $('#bsd-clear-private-data').on('click', async function () {
        let button = $(this)
        button.prop('disabled', true).text('Clearing…')
        try {
            let response = await chrome.runtime.sendMessage({
                from: 'sidepanel.js',
                to: 'background.js',
                title: 'clear_private_session_data'
            })
            if (!response || response.ok !== true) {
                throw new Error(response && response.error ? response.error : 'Private data could not be cleared.')
            }
            await handlePrivateDataCleared(Number(response.generation), true)
        } catch (e) {
            setMapperStatus('Private session data could not be cleared. Try again.', true)
        } finally {
            button.prop('disabled', false).text('Clear Private Session Data').trigger('focus')
        }
    })
}

async function handlePrivateDataCleared(generation, showStatus = false) {
    let nextGeneration = Number(generation)
    if (!Number.isSafeInteger(nextGeneration) || nextGeneration < 0) {
        nextGeneration = await BsdPrivateData.getGeneration()
    }
    if (canvasFetchController) {
        canvasFetchController.abort()
    }
    mapperState.privacyGeneration = nextGeneration
    mapperState.canvasBaseUrl = ''
    mapperState.selectedCanvasCourseId = ''
    mapperState.copiedCanvasAssignmentId = ''
    mapperState.canvasCourses = []
    mapperState.canvasAssignmentsByCourse = {}
    mapperState.submissionsByAssignmentByCourse = {}
    mapperState.canvasSubmissionSyncByCourse = {}
    mapperState.canvasStudentsByCourse = {}
    mapperState.assignments = []
    mapperState.submissionsByAssignment = {}
    mapperState.synergyStudentIds = []
    mapperState.canvasAuthRequired = false

    closeScoreTableModal()
    $('#bsd-map-cards').empty()
    mappingCardCounter = 0
    mappingRowCounter = 0
    renderCanvasCourseOptions()
    renderCanvasAssignmentSummary()
    clearCanvasFetchProgress()
    updateMapperReadyUi()
    if (showStatus) {
        setMapperStatus('Private student and Canvas session data cleared. Saved mappings and settings were kept.')
    }
}

async function initializeCanvasSourceUi() {
    mapperState.canvasIncludeConcludedCourses = false
    mapperState.canvasCourseFilter = ''
    setRefreshActivity(false)
    let restoredCanvasCourse = restoreConfiguredCanvasCourseFromState()
    renderCanvasCourseOptions()
    renderCanvasAssignmentSummary()
    setCanvasFetchStatus('')
    clearCanvasFetchProgress()
    updateCanvasActionButtons()

    if (restoredCanvasCourse) {
        let courseLabel = getCanvasCourseDisplayName(restoredCanvasCourse) || `Course ${restoredCanvasCourse.id}`
        let assignmentCount = getCourseAssignmentsFromCache(restoredCanvasCourse.id).length
        let assignmentText = assignmentCount === 1 ? '1 cached assignment' : `${assignmentCount} cached assignments`
        setCanvasCourseStatus(
            `Restored saved Canvas course: ${courseLabel} (${assignmentText}). Loading all Canvas courses...`
        )
    } else {
        setCanvasCourseStatus('No saved Canvas course for this Synergy class. Loading courses...')
    }

    await loadCanvasCourses(false)
}

function wireBackgroundEvents() {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'session' && changes[BsdPrivateData.GENERATION_KEY]) {
            let nextGeneration = Number(changes[BsdPrivateData.GENERATION_KEY].newValue)
            if (Number.isSafeInteger(nextGeneration) && nextGeneration !== mapperState.privacyGeneration) {
                void handlePrivateDataCleared(nextGeneration, true)
            }
            return
        }
        if (areaName === 'local') {
            let mappingChanged = Boolean(
                changes[mapperStorageKey] ||
                changes[mapperMappingsByPairStorageKey]
            )
            if (mappingChanged) {
                invalidateOpenScoreTablePreview('Mappings changed. Close and reopen the score table to refresh the preview.', true)
            }
            if (mappingChanged && suppressNextMappingsRefresh) {
                suppressNextMappingsRefresh = false
                return
            }

            let relevant = mappingChanged
            if (relevant && suppressLocalRefreshEvents) {
                return
            }
            if (relevant) {
                refreshMapperPanel(false)
            }
            return
        }

        if (areaName === 'sync' && (
            changes.roundUpFrom ||
            changes.missingPref ||
            changes[BsdScoreConversion.STORAGE_KEY]
        )) {
            invalidateOpenScoreTablePreview('Score settings changed. Close and reopen the score table to refresh the preview.')
            refreshMapperPanel(false)
        }
    })

    chrome.tabs.onActivated.addListener(() => {
        refreshMapperPanel(false)
    })

    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (!mapperState.activeTabId) {
            return
        }
        if (tabId !== mapperState.activeTabId) {
            return
        }
        if (changeInfo.status === 'complete') {
            refreshMapperPanel(false)
        }
    })
}

$(async () => {
    mapperState.privacyGeneration = await BsdPrivateData.initialize()
    wireUiEvents()
    wireInstructionHoverUi()
    wireBackgroundEvents()
    await refreshMapperPanel(true)
    await initializeCanvasSourceUi()
})

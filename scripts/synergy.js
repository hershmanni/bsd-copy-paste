/* Synergy gradebook context, preview, and paste bridge. */

const waitFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function asyncForEach(array, callback) {
    for (let index = 0; index < array.length; index++) {
        await callback(array[index], index, array)
    }
}

function runtimeSendMessage(message) {
    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(message, (response) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message))
                return
            }
            resolve(response)
        })
    })
}

function getFrameDocument() {
    let docs = [document]

    try {
        if (window.frames && window.frames.length > 0) {
            for (let i = 0; i < window.frames.length; i++) {
                try {
                    if (window.frames[i] && window.frames[i].document) {
                        docs.push(window.frames[i].document)
                    }
                } catch (frameErr) {
                    // pass inaccessible frame
                }
            }
        }
    } catch (e) {
        // pass
    }

    for (let i = 0; i < docs.length; i++) {
        let doc = docs[i]
        try {
            if ($(doc).find('.dx-datagrid-rowsview table').length > 0) {
                return doc
            }
        } catch (docErr) {
            // pass
        }
    }

    for (let i = 0; i < docs.length; i++) {
        let doc = docs[i]
        try {
            if ($(doc).find('.dx-datagrid-headers table').length > 0) {
                return doc
            }
        } catch (docErr) {
            // pass
        }
    }

    try {
        if (document && document.body) {
            return document
        }
    } catch (e) {
        // pass
    }
    return null
}

function getAccessibleDocuments() {
    let docs = [document]

    try {
        if (window.frames && window.frames.length > 0) {
            for (let i = 0; i < window.frames.length; i++) {
                try {
                    if (window.frames[i] && window.frames[i].document) {
                        docs.push(window.frames[i].document)
                    }
                } catch (frameErr) {
                    // pass inaccessible frame
                }
            }
        }
    } catch (e) {
        // pass
    }

    return docs
}

function checkSynergyGradebookPage() {
    let href = String(window.location.href || '')
    if (!href.match(/\/POV_TXP_MAIN\.aspx/i)) {
        return {
            eligible: false,
            reason: 'Not on POV_TXP_MAIN.aspx.'
        }
    }

    let docs = getAccessibleDocuments()
    let pageTitle = ''
    for (let i = 0; i < docs.length; i++) {
        try {
            let titleElement = docs[i].querySelector('div.PageTitle')
            let titleText = normalizeHeaderText(titleElement ? titleElement.textContent : '')
            if (titleText) {
                pageTitle = titleText
                break
            }
        } catch (e) {
            // pass inaccessible document
        }
    }

    if (!pageTitle) {
        return {
            eligible: false,
            reason: 'Page title element not found.'
        }
    }

    if (normalizeHeaderText(pageTitle).toLowerCase() !== 'grade book') {
        return {
            eligible: false,
            reason: `Current page is "${pageTitle}", not Grade Book.`
        }
    }

    return {
        eligible: true,
        reason: 'OK'
    }
}

function startSynergyGradebookEligibilityMonitor() {
    if (globalThis.__bsdGradebookEligibilityMonitorState) {
        return
    }

    let state = {
        lastFingerprint: '',
        scheduled: false,
        observedDocuments: new Map()
    }
    globalThis.__bsdGradebookEligibilityMonitorState = state

    let scheduleEligibilityCheck = () => {
        if (state.scheduled) {
            return
        }
        state.scheduled = true
        window.setTimeout(async () => {
            state.scheduled = false
            refreshObservedDocuments()
            let check = checkSynergyGradebookPage()
            let fingerprint = `${check.eligible ? 'eligible' : 'ineligible'}:${check.reason}`
            if (fingerprint === state.lastFingerprint) {
                return
            }
            state.lastFingerprint = fingerprint
            try {
                await chrome.runtime.sendMessage({
                    from: 'synergy.js',
                    to: 'background.js',
                    title: 'gradebook_eligibility_changed',
                    eligible: check.eligible,
                    reason: check.reason
                })
            } catch (e) {
                // The service worker or extension may be reloading.
            }
        }, 50)
    }

    let observeDocument = (doc) => {
        if (!doc || !doc.documentElement) {
            return
        }
        let title = doc.querySelector('div.PageTitle')
        let target = title ? (title.parentElement || title) : doc.documentElement
        let current = state.observedDocuments.get(doc)
        if (current && current.target === target) {
            return
        }
        if (current) {
            current.observer.disconnect()
        }
        let observer = new MutationObserver(scheduleEligibilityCheck)
        observer.observe(target, {
            childList: true,
            subtree: true,
            characterData: true
        })
        state.observedDocuments.set(doc, { observer: observer, target: target })
    }

    let refreshObservedDocuments = () => {
        getAccessibleDocuments().forEach(observeDocument)
    }

    document.addEventListener('DOMContentLoaded', scheduleEligibilityCheck, { once: true })
    document.addEventListener('load', scheduleEligibilityCheck, true)
    window.addEventListener('pageshow', scheduleEligibilityCheck)
    refreshObservedDocuments()
    scheduleEligibilityCheck()
}

function getSynergyFocusDisplayString(preferredDoc = null) {
    let docs = []
    if (preferredDoc) {
        docs.push(preferredDoc)
    }
    getAccessibleDocuments().forEach((doc) => {
        if (!docs.includes(doc)) {
            docs.push(doc)
        }
    })

    for (let i = 0; i < docs.length; i++) {
        try {
            let focusNode = $(docs[i])
                .find('span[data-bind*="FocusDisplayString"]')
                .filter((_, el) => normalizeHeaderText($(el).text()))
                .first()
            if (focusNode.length > 0) {
                return normalizeHeaderText(focusNode.text())
            }
        } catch (e) {
            // pass inaccessible document
        }
    }

    return ''
}

function synergy_env_ready() {
    let doc = getFrameDocument()
    if (!doc) {
        return false
    }

    let switches = $(doc).find('div.dx-switch-handle')
    if (switches.length < 2) {
        return true
    }

    let readSwitchPosition = (index) => {
        let style = $(switches[index]).attr('style') || ''
        let match = style.match(/\d+/)
        return match ? match[0] : null
    }

    let ready = true
    let grade_detail_default = readSwitchPosition(0) == '100'
    if (!grade_detail_default) {
        ready = false
        try {
            switches[0].click()
        } catch (e) {
            console.warn('SYNERGY_GRADE_DETAIL_DEFAULT_TOGGLE_FAILED')
        }
    }

    let grade_detail_off = readSwitchPosition(1) == '0'
    if (!grade_detail_off) {
        ready = false
        try {
            switches[1].click()
        } catch (e) {
            console.warn('SYNERGY_GRADE_DETAIL_OFF_TOGGLE_FAILED')
        }
    }

    return ready
}

function getSynergyScoresTable() {
    let doc = getFrameDocument()
    if (!doc) {
        return null
    }
    return $(doc).find('.dx-datagrid-rowsview table').eq(0)
}

function getVisibleSynergyStudentIds(limit = 200) {
    let scoreTable = getSynergyScoresTable()
    if (!scoreTable || scoreTable.length === 0) {
        return []
    }

    let ids = []
    let seen = new Set()

    scoreTable.find('span.student-perm-id').each((_, element) => {
        let id = normalizeHeaderText($(element).text())
        if (!id || seen.has(id)) {
            return
        }

        seen.add(id)
        ids.push(id)
        if (ids.length >= limit) {
            return false
        }
    })

    return ids
}

async function getSynergyScoreTablePreviewByStudent(colIndexes) {
    let response = await runtimeSendMessage({
        to: 'background.js',
        from: 'synergy.js',
        title: 'get_score_table_preview',
        colIndexes: Array.isArray(colIndexes) ? colIndexes : []
    })

    if (!response || response.ok !== true) {
        let errText = response && response.error ? response.error : 'Could not inspect current Synergy cell values.'
        throw new Error(errText)
    }

    return response.result || {}
}

function normalizeHeaderText(text) {
    if (!text) {
        return ''
    }
    return text
        .replace(/\s+/g, ' ')
        .replace(/[|]+/g, ' ')
        .trim()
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

function getHeaderCellText(headerCell) {
    if (!headerCell || headerCell.length === 0) {
        return ''
    }

    let templateType = getHeaderTemplateType(headerCell)
    let assignmentTitle = normalizeHeaderText(headerCell.find('.assignment-title span').first().text())
    if (assignmentTitle) {
        if (templateType === 'assignment' || templateType === 'standards_assignment') {
            return cleanSynergyAssignmentLabel(assignmentTitle)
        }
        return assignmentTitle
    }

    let bandLabel = normalizeHeaderText(headerCell.find('.header-cell.band-cell').first().text())
    if (bandLabel) {
        return cleanSynergyAssignmentLabel(bandLabel)
    }

    let clean = normalizeHeaderText(headerCell.text())
    if (templateType === 'assignment' || templateType === 'standards_assignment') {
        clean = cleanSynergyAssignmentLabel(clean)
    }
    if (clean) {
        return clean
    }

    let ariaLabel = normalizeHeaderText(String(headerCell.attr('aria-label') || ''))
    if (ariaLabel.toLowerCase().startsWith('column ')) {
        ariaLabel = ariaLabel.slice(7).trim()
    }
    return ariaLabel
}

function getHeaderTemplateType(headerCell) {
    if (!headerCell || headerCell.length === 0) {
        return ''
    }

    let options = String(headerCell.find('[data-options*="dxTemplate"]').first().attr('data-options') || '')
    if (options.includes('standardsAssignmentHeaderTemplate')) {
        return 'standards_assignment'
    }
    if (options.includes('standardsHeaderTemplate')) {
        return 'standards'
    }
    if (options.includes('assignmentHeaderNoScoreEntryTemplate')) {
        return 'comment'
    }
    if (options.includes('assignmentHeaderTemplate')) {
        return 'assignment'
    }
    return ''
}

function detectSynergyViewMode(doc, leafHeaders) {
    let standardsAssignmentCount = 0
    leafHeaders.each((_, cellEl) => {
        let templateType = getHeaderTemplateType($(cellEl))
        if (templateType === 'standards_assignment') {
            standardsAssignmentCount += 1
        }
    })

    if (standardsAssignmentCount > 0) {
        return 'view_by_standard'
    }

    let modeText = normalizeHeaderText($(doc).find('[data-bind*="displayModeButtonConfig"]').first().text()).toLowerCase()
    if (modeText.includes('view by standard')) {
        return 'view_by_standard'
    }
    if (modeText.includes('view by assignment')) {
        return 'view_by_assignment'
    }

    return 'view_by_assignment'
}

function getHeaderBandRanges(headerRows) {
    let ranges = []
    if (!headerRows || headerRows.length < 2) {
        return ranges
    }

    let cursor = 0
    $(headerRows[0]).find('td[role="columnheader"]').each((_, cellEl) => {
        let cell = $(cellEl)
        let rowSpan = Number(cell.attr('rowspan') || 1)
        let colSpan = Number(cell.attr('colspan') || 1)
        if (rowSpan >= 2) {
            return
        }

        let label = getHeaderCellText(cell)
        ranges.push({
            start: cursor,
            end: cursor + colSpan - 1,
            label: label
        })
        cursor += colSpan
    })
    return ranges
}

function getBandLabelForLeafIndex(leafIndex, bandRanges) {
    for (let i = 0; i < bandRanges.length; i++) {
        let band = bandRanges[i]
        if (leafIndex >= band.start && leafIndex <= band.end) {
            return band.label
        }
    }
    return ''
}

function buildHeaderMetaById(doc) {
    let metaById = {}
    let headerRows = $(doc).find('.dx-datagrid-headers table tr')
    if (headerRows.length === 0) {
        return {
            metaById: metaById,
            viewMode: 'view_by_assignment'
        }
    }

    let leafHeaders = $(headerRows[headerRows.length - 1]).find('td[role="columnheader"][id]')
    let viewMode = detectSynergyViewMode(doc, leafHeaders)

    $(doc).find('.dx-datagrid-headers table td[role="columnheader"][id]').each((_, cellEl) => {
        let cell = $(cellEl)
        let id = String(cell.attr('id') || '')
        if (!id) {
            return
        }

        metaById[id] = {
            leafLabel: getHeaderCellText(cell),
            bandLabel: '',
            templateType: getHeaderTemplateType(cell)
        }
    })

    if (headerRows.length < 2) {
        return {
            metaById: metaById,
            viewMode: viewMode
        }
    }

    let bandRanges = getHeaderBandRanges(headerRows)
    leafHeaders.each((leafIndex, cellEl) => {
        let id = String($(cellEl).attr('id') || '')
        if (!id) {
            return
        }

        if (!metaById[id]) {
            metaById[id] = {
                leafLabel: getHeaderCellText($(cellEl)),
                bandLabel: '',
                templateType: getHeaderTemplateType($(cellEl))
            }
        }
        metaById[id].bandLabel = getBandLabelForLeafIndex(leafIndex, bandRanges)
        metaById[id].templateType = getHeaderTemplateType($(cellEl))
    })

    return {
        metaById: metaById,
        viewMode: viewMode
    }
}

function isExcludedMapperColumnLabel(label) {
    let normalized = normalizeHeaderText(label).toLowerCase()
    if (!normalized) {
        return true
    }
    return ['student name', 'score', 'mark', 'cmt'].includes(normalized)
}

function shouldIncludeCellForMapping(cellEl) {
    let cell = $(cellEl)
    if (!cell.hasClass('dx-editor-cell')) {
        return false
    }

    let gradeBookId = String(cell.attr('data-grade-book-id') || '').trim()
    if (!gradeBookId) {
        return false
    }

    return true
}

function getVisibleSynergyColumns() {
    let doc = getFrameDocument()
    if (!doc) {
        return []
    }

    let scoreTable = getSynergyScoresTable()
    if (!scoreTable || scoreTable.length === 0) {
        return []
    }

    let headerInfo = buildHeaderMetaById(doc)
    let headerMetaById = headerInfo.metaById || {}
    let viewMode = headerInfo.viewMode || 'view_by_assignment'
    let found = new Set()
    let columns = []

    // Use rows-view cells as source of truth for visible leaf columns.
    let firstDataRow = scoreTable.find('tr').filter((_, row) => {
        return $(row).find('td[aria-colindex]').length > 0
    }).first()

    firstDataRow.find('td[aria-colindex]').each((_, element) => {
        let col_index = String($(element).attr('aria-colindex') || '')
        if (!col_index || found.has(col_index)) {
            return
        }
        if (!shouldIncludeCellForMapping(element)) {
            return
        }

        let headerId = String($(element).attr('aria-describedby') || '')
        let meta = headerMetaById[headerId] || {}
        let leafLabel = normalizeHeaderText(meta.leafLabel || '')
        let bandLabel = normalizeHeaderText(meta.bandLabel || '')
        let templateType = String(meta.templateType || '')

        let assignmentLabel = ''
        let altLabel = ''
        if (viewMode === 'view_by_standard') {
            if (templateType !== 'standards_assignment') {
                return
            }
            assignmentLabel = leafLabel || bandLabel || `Column ${col_index}`
            altLabel = bandLabel || leafLabel || assignmentLabel
        } else {
            if (isExcludedMapperColumnLabel(leafLabel)) {
                return
            }
            assignmentLabel = bandLabel || leafLabel || `Column ${col_index}`
            altLabel = leafLabel || assignmentLabel
        }

        if (!assignmentLabel || !altLabel) {
            return
        }

        found.add(col_index)
        let label = assignmentLabel
        if (assignmentLabel !== altLabel) {
            label = `${assignmentLabel} > ${altLabel}`
        }

        columns.push({
            col_index: col_index,
            label: label,
            assignment_label: assignmentLabel,
            alt_label: altLabel,
            header_id: headerId
        })
    })

    columns.sort((a, b) => Number(a.col_index) - Number(b.col_index))
    return columns
}

async function paste_scores_to_column(submissions, column_index, rubricId, outcomeName, settingsSnapshot) {
    let synergy_scores_table = getSynergyScoresTable()
    if (!synergy_scores_table || synergy_scores_table.length === 0) {
        throw new Error('Synergy score table not found.')
    }

    let col_index = column_index
    if (!col_index) {
        let doc = getFrameDocument()
        col_index = $(doc.activeElement).closest('td').attr('aria-colindex')
    }

    if (!col_index) {
        throw new Error('Could not determine target Synergy column.')
    }

    let visibleSynergyIds = []
    let rowIndexByStudentId = {}
    synergy_scores_table.find('span.student-perm-id').each((_, element) => {
        let thisId = String($(element).text() || '').trim()
        visibleSynergyIds.push(thisId)
        if (thisId && !rowIndexByStudentId[thisId]) {
            rowIndexByStudentId[thisId] = String($(element).closest('tr').attr('aria-rowindex') || '')
        }
    })

    let prepared = BsdScoreConversion.preparePasteRows({
        visibleSynergyIds: visibleSynergyIds,
        submissions: submissions,
        rubricId: rubricId,
        outcomeName: outcomeName,
        snapshot: settingsSnapshot
    })
    if (!prepared.ok) {
        throw new Error(`Score conversion blocked: ${prepared.error}`)
    }

    let matched = 0
    let pushed = 0
    let skippedTarget = 0
    let skippedIdentical = 0
    let skippedNoCanvasMatch = 0
    let skippedNoPasteValue = 0
    let failedInjection = 0
    let filledNoCanvasMatch = 0
    let invalidScore = 0
    let ambiguousId = 0
    let pendingInjections = []

    prepared.rows.forEach((preparedRow) => {
        let id = preparedRow.synergyId
        let result = preparedRow.result
        if (result.status === 'error') {
            skippedTarget++
            invalidScore++
            if (String(result.reason || '').toLowerCase().includes('duplicate') || String(result.reason || '').toLowerCase().includes('multiple')) {
                ambiguousId++
            }
            return
        }
        if (result.status === 'skip') {
            skippedTarget++
            if (preparedRow.synthesized) {
                skippedNoCanvasMatch++
            } else {
                skippedNoPasteValue++
            }
            return
        }
        matched++
        if (preparedRow.synthesized) {
            filledNoCanvasMatch++
        }

        let row_index = rowIndexByStudentId[id]

        if (!row_index) {
            skippedTarget++
            failedInjection++
            return
        }

        pendingInjections.push({
            score: result.value,
            late: Boolean(preparedRow.scoreRecord && preparedRow.scoreRecord.late),
            excused: Boolean(preparedRow.scoreRecord && preparedRow.scoreRecord.excused),
            missing: Boolean(preparedRow.scoreRecord && preparedRow.scoreRecord.missing),
            synergy_id: id,
            row: row_index,
            col: String(col_index)
        })
    })

    async function runSequentialInjectionFallback(injections) {
        let fallbackPushed = 0
        let fallbackFailed = 0
        let fallbackSkippedIdentical = 0

        await asyncForEach(injections, async (injection) => {
            let message = {
                to: 'background.js',
                from: 'synergy.js',
                title: 'inject',
                score: injection.score,
                late: injection.late,
                excused: injection.excused,
                missing: injection.missing,
                synergy_id: injection.synergy_id,
                row: injection.row,
                col: injection.col
            }

            try {
                let injectResult = await runtimeSendMessage(message)
                if (!injectResult || injectResult.ok !== true) {
                    let errText = injectResult && injectResult.error ? injectResult.error : 'Unknown injection failure.'
                    throw new Error(errText)
                }
                let writeResult = injectResult.result && typeof injectResult.result === 'object'
                    ? injectResult.result
                    : {}
                if (Boolean(writeResult.skipped_identical) || writeResult.updated === false) {
                    fallbackSkippedIdentical++
                } else {
                    fallbackPushed++
                }
            } catch (e) {
                console.warn('SYNERGY_SCORE_INJECTION_FAILED')
                fallbackFailed++
            }
        })

        return {
            pushed: fallbackPushed,
            failed: fallbackFailed,
            skipped_identical: fallbackSkippedIdentical
        }
    }

    if (pendingInjections.length > 0) {
        try {
            let batchMessage = {
                to: 'background.js',
                from: 'synergy.js',
                title: 'inject_batch',
                updates: pendingInjections
            }
            let batchResult = await runtimeSendMessage(batchMessage)
            if (!batchResult || batchResult.ok !== true || !batchResult.result) {
                let errText = batchResult && batchResult.error ? batchResult.error : 'Unknown batch injection failure.'
                throw new Error(errText)
            }

            let updatedCount = Number(batchResult.result.updated_count || 0)
            let skippedIdenticalCount = Number(batchResult.result.skipped_identical_count || 0)
            let failedCount = Number(batchResult.result.failed_count || 0)
            if (!Number.isFinite(updatedCount) || !Number.isFinite(skippedIdenticalCount) || !Number.isFinite(failedCount)) {
                throw new Error('Batch injection returned invalid counters.')
            }

            pushed += Math.max(0, updatedCount)
            skippedIdentical += Math.max(0, skippedIdenticalCount)
            failedInjection += Math.max(0, failedCount)
            skippedTarget += Math.max(0, failedCount)
        } catch (e) {
            console.warn('SYNERGY_BATCH_INJECTION_FALLBACK')
            let fallbackResult = await runSequentialInjectionFallback(pendingInjections)
            pushed += fallbackResult.pushed
            skippedIdentical += fallbackResult.skipped_identical
            failedInjection += fallbackResult.failed
            skippedTarget += fallbackResult.failed
        }
    }

    return {
        target_total: prepared.summary.visibleStudents,
        matched: matched,
        pushed: pushed,
        skipped: skippedTarget,
        skipped_target: skippedTarget,
        skipped_identical: skippedIdentical,
        skipped_no_canvas_match: skippedNoCanvasMatch,
        skipped_no_paste_value: skippedNoPasteValue,
        user_skipped: prepared.summary.skip,
        failed_injection: failedInjection,
        filled_no_canvas_match: filledNoCanvasMatch,
        out_of_scope_scores: prepared.summary.outOfScopeSubmissions,
        synthetic_missing: prepared.summary.synthesized,
        invalid_score: invalidScore,
        invalid_value: Math.max(0, invalidScore - ambiguousId),
        ambiguous_id: ambiguousId,
        blank_student_ids: prepared.summary.blankVisibleIds + prepared.summary.blankSubmissionIds,
        col_index: String(col_index)
    }
}

function isTrustedExtensionSender(sender) {
    return Boolean(sender && sender.id === chrome.runtime.id)
}

function isTrustedMessageSource(request, sender) {
    if (!isTrustedExtensionSender(sender)) return false

    let extensionRoot = chrome.runtime.getURL('')
    if (request && request.from === 'sidepanel.js') {
        return sender.url === chrome.runtime.getURL('sidepanel.html')
    }
    if (request && request.from === 'background.js') {
        return !sender.tab && (!sender.url || sender.url.startsWith(extensionRoot))
    }
    return false
}

function isValidRubricAssessment(value) {
    if (value == null) return true
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false

    let rubricIds = Object.keys(value)
    if (rubricIds.length > 100) return false
    return rubricIds.every((rubricId) => {
        let criterion = value[rubricId]
        if (!rubricId || rubricId.length > 256 || !criterion || typeof criterion !== 'object' || Array.isArray(criterion)) {
            return false
        }
        if (!Object.prototype.hasOwnProperty.call(criterion, 'points')) return true
        let points = criterion.points
        return points == null || ((typeof points === 'number' || typeof points === 'string') && String(points).length <= 64)
    })
}

function isValidPasteSubmission(submission) {
    return Boolean(
        submission && typeof submission === 'object' && !Array.isArray(submission) &&
        String(submission.synergy_id || '').length > 0 && String(submission.synergy_id || '').length <= 128 &&
        typeof submission.excused === 'boolean' &&
        typeof submission.late === 'boolean' &&
        typeof submission.missing === 'boolean' &&
        isValidRubricAssessment(submission.rubric_assessment)
    )
}

function isValidPasteRequest(request) {
    let mapping = request && request.mapping
    let target = request && request.target
    let submissions = request && request.submissions
    if (!mapping || typeof mapping !== 'object' || !target || typeof target !== 'object') {
        return false
    }
    if (!Array.isArray(submissions) || submissions.length === 0 || submissions.length > 2000) {
        return false
    }
    let colIndex = String(mapping.col_index || '')
    let assignmentId = String(mapping.assignment_id || '')
    let rubricId = String(mapping.rubric_id || '')
    let targetAssignmentId = String(target.assignmentId || '')
    let targetRubricId = String(target.rubricId || '')
    let outcomeName = BsdScoreConversion.normalizeOutcomeName(mapping.outcome_name)
    let targetOutcomeName = BsdScoreConversion.normalizeOutcomeName(target.outcomeName)
    return Boolean(
        /^\d{1,5}$/.test(colIndex) &&
        assignmentId && assignmentId.length <= 128 && assignmentId === targetAssignmentId &&
        rubricId && rubricId.length <= 256 && rubricId === targetRubricId &&
        outcomeName && outcomeName.length <= 512 && outcomeName === targetOutcomeName &&
        submissions.every(isValidPasteSubmission)
    )
}

function normalizePasteSubmissions(submissions) {
    return submissions.map((submission) => ({
        synergy_id: String(submission.synergy_id || ''),
        excused: Boolean(submission.excused),
        late: Boolean(submission.late),
        missing: Boolean(submission.missing),
        rubric_assessment: submission.rubric_assessment
    }))
}

function myListener(request, sender, sendResponse) {
    if (!request || typeof request !== 'object' || !isTrustedMessageSource(request, sender)) {
        return false
    }

    if (
        request.to == 'synergy.js' &&
        request.title == 'check_gradebook_page' &&
        (request.from == 'sidepanel.js' || request.from == 'background.js')
    ) {
        let check = checkSynergyGradebookPage()
        sendResponse({
            ok: true,
            eligible: check.eligible,
            reason: check.reason
        })
        return false
    }

    if (request.from == 'background.js' && request.to == 'synergy.js' && request.title == 'score_settings_error') {
        window.alert(`BSD Grade Sync could not paste. ${String(request.error || 'Review Settings.')}`)
        sendResponse('Score settings error displayed.')
        return false
    }

    if (request.from == 'sidepanel.js' && request.to == 'synergy.js' && request.title == 'get_mapper_context') {
        ;(async () => {
            try {
                let check = checkSynergyGradebookPage()
                if (!check.eligible) {
                    sendResponse({
                        ok: false,
                        error: `Mapper unavailable: ${check.reason}`
                    })
                    return
                }

                let mapperDoc = getFrameDocument()
                if (!mapperDoc) {
                    sendResponse({
                        ok: false,
                        error: 'Synergy gradebook table not ready yet.'
                    })
                    return
                }

                let headerInfo = buildHeaderMetaById(mapperDoc)
                let columns = getVisibleSynergyColumns()
                let studentIds = getVisibleSynergyStudentIds(200)
                let focusDisplayString = getSynergyFocusDisplayString(mapperDoc)
                sendResponse({
                    ok: true,
                    columns: columns,
                    studentIds: studentIds,
                    viewMode: headerInfo.viewMode || 'view_by_assignment',
                    focusDisplayString: focusDisplayString
                })
            } catch (e) {
                sendResponse({
                    ok: false,
                    error: 'Could not read the current Synergy gradebook context.'
                })
            }
        })()
        return true
    }

    if (request.from == 'sidepanel.js' && request.to == 'synergy.js' && request.title == 'get_score_table_preview') {
        ;(async () => {
            try {
                let check = checkSynergyGradebookPage()
                if (!check.eligible) {
                    sendResponse({
                        ok: false,
                        error: `Mapper unavailable: ${check.reason}`
                    })
                    return
                }

                let result = await getSynergyScoreTablePreviewByStudent(request.colIndexes)
                sendResponse({
                    ok: true,
                    result: result
                })
            } catch (e) {
                sendResponse({
                    ok: false,
                    error: 'Could not preview the current Synergy score cells.'
                })
            }
        })()
        return true
    }

    if (request.from == 'sidepanel.js' && request.to == 'synergy.js' && request.title == 'paste_mapping') {
        ;(async () => {
            try {
                let check = checkSynergyGradebookPage()
                if (!check.eligible) {
                    sendResponse({
                        ok: false,
                        error: `Mapper unavailable: ${check.reason}`
                    })
                    return
                }

                if (!isValidPasteRequest(request)) {
                    throw new Error('Paste request was invalid or too large.')
                }

                let snapshotResult = BsdScoreConversion.validateSettingsSnapshot(request.settingsSnapshot)
                if (!snapshotResult.ok) {
                    throw new Error(`Score conversion settings are invalid: ${snapshotResult.error}`)
                }
                let mapping = request.mapping
                let target = request.target
                let result = await paste_scores_to_column(
                    normalizePasteSubmissions(request.submissions),
                    String(mapping.col_index),
                    String(target.rubricId),
                    BsdScoreConversion.normalizeOutcomeName(target.outcomeName),
                    snapshotResult.snapshot
                )
                sendResponse({
                    ok: true,
                    result: result
                })
            } catch (e) {
                sendResponse({
                    ok: false,
                    error: 'Paste failed. Review the selected mappings and settings, then try again.'
                })
            }
        })()
        return true
    }

    return false
}

if (!chrome.runtime.onMessage.hasListener(myListener)) {
    chrome.runtime.onMessage.addListener(myListener)
}

startSynergyGradebookEligibilityMonitor()

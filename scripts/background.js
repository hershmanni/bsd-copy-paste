importScripts('private-data.js', 'score-conversion.js')

const ACTION_POPUP_INFO = 'popup_info.html'
const SIDEPANEL_PATH = 'sidepanel.html'
const OPEN_SIDEPANEL_TAB_KEY_PREFIX = 'gradeSync.panel.open.'

function isSynergyUrl(url) {
    return Boolean(
        url &&
        (
            String(url).match(/^https\:\/\/synergy\.beaverton\.k12\.or\.us\//) ||
            String(url).match(/^https\:\/\/syntrn\.beaverton\.k12\.or\.us\//)
        )
    )
}

function isMessagingConnectionError(err) {
    let message = String(err && err.message ? err.message : err || '')
    return (
        message.includes('Could not establish connection') ||
        message.includes('Receiving end does not exist')
    )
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

async function ensureSynergyContentScript(tabId) {
    await chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['scripts/jquery-3.7.1.min.js', 'scripts/score-conversion.js', 'scripts/synergy.js']
    })
}

async function checkSynergyGradebookTab(tab) {
    if (!tab || !tab.id || !isSynergyUrl(tab.url)) {
        return { eligible: false, reason: 'Not a Synergy tab.' }
    }

    let message = {
        from: 'background.js',
        to: 'synergy.js',
        title: 'check_gradebook_page'
    }

    try {
        let response = await sendMessageToTab(tab.id, message)
        if (response && response.ok === true) {
            return {
                eligible: Boolean(response.eligible),
                reason: response.reason || ''
            }
        }
    } catch (e) {
        if (!isMessagingConnectionError(e)) {
            return { eligible: false, reason: 'Could not verify Synergy Grade Book page.' }
        }

        try {
            await ensureSynergyContentScript(tab.id)
            let retry = await sendMessageToTab(tab.id, message)
            if (retry && retry.ok === true) {
                return {
                    eligible: Boolean(retry.eligible),
                    reason: retry.reason || ''
                }
            }
        } catch (retryErr) {
            return { eligible: false, reason: 'Could not verify Synergy Grade Book page.' }
        }
    }

    return { eligible: false, reason: 'Could not verify Synergy Grade Book page.' }
}

async function setActionPopupSafe(tabId, popupPath) {
    try {
        await chrome.action.setPopup({
            tabId: tabId,
            popup: popupPath
        })
    } catch (e) {
        console.warn('ACTION_POPUP_UPDATE_FAILED')
    }
}

async function setSidePanelOptionsSafe(tabId, enabled) {
    if (!chrome.sidePanel || !chrome.sidePanel.setOptions) {
        return
    }
    try {
        let options = {
            tabId: tabId,
            enabled: Boolean(enabled)
        }
        if (enabled) {
            options.path = SIDEPANEL_PATH
        }
        await chrome.sidePanel.setOptions(options)
    } catch (e) {
        console.warn('SIDE_PANEL_OPTIONS_UPDATE_FAILED')
    }
}

function getOpenSidePanelStorageKey(windowId) {
    return `${OPEN_SIDEPANEL_TAB_KEY_PREFIX}${windowId}`
}

async function getTrackedOpenSidePanelTab(windowId) {
    let key = getOpenSidePanelStorageKey(windowId)
    let stored = await chrome.storage.session.get(key)
    return Number(stored[key]) || null
}

async function trackOpenSidePanel(info) {
    if (!info || !Number.isInteger(info.windowId) || !Number.isInteger(info.tabId)) {
        return
    }
    await chrome.storage.session.set({
        [getOpenSidePanelStorageKey(info.windowId)]: info.tabId
    })
}

async function clearTrackedOpenSidePanel(windowId, expectedTabId = null) {
    if (!Number.isInteger(windowId)) {
        return false
    }
    let key = getOpenSidePanelStorageKey(windowId)
    if (expectedTabId != null) {
        let trackedTabId = await getTrackedOpenSidePanelTab(windowId)
        if (trackedTabId !== expectedTabId) {
            return false
        }
    }
    await chrome.storage.session.remove(key)
    return true
}

async function clearPrivateDataWhenNoPanelsRemain() {
    let stored = await chrome.storage.session.get(null)
    let hasOpenPanel = Object.keys(stored).some((key) => key.startsWith(OPEN_SIDEPANEL_TAB_KEY_PREFIX))
    if (!hasOpenPanel) {
        await BsdPrivateData.clearPrivateData()
    }
}

async function finishSidePanelClose(windowId, expectedTabId = null) {
    let removed = await clearTrackedOpenSidePanel(windowId, expectedTabId)
    if (!removed) {
        return false
    }
    await clearPrivateDataWhenNoPanelsRemain()
    return true
}

async function closeSidePanelForTab(tabId, windowId) {
    if (!Number.isInteger(tabId) || !chrome.sidePanel || !chrome.sidePanel.close) {
        return false
    }
    try {
        await chrome.sidePanel.close({ tabId: tabId })
        return true
    } catch (e) {
        if (Number.isInteger(windowId)) {
            try {
                await chrome.sidePanel.close({ windowId: windowId })
                return true
            } catch (windowError) {
                console.warn('SIDE_PANEL_WINDOW_CLOSE_FAILED')
            }
        } else {
            console.warn('SIDE_PANEL_TAB_CLOSE_FAILED')
        }
    }
    return false
}

async function applyGradebookEligibilityToTab(tab, eligible) {
    if (!tab || !Number.isInteger(tab.id)) {
        return
    }
    let isEligible = Boolean(eligible && isSynergyUrl(tab.url))
    if (!isEligible) {
        await closeSidePanelForTab(tab.id, tab.windowId)
    }
    await setActionPopupSafe(tab.id, isEligible ? '' : ACTION_POPUP_INFO)
    await setSidePanelOptionsSafe(tab.id, isEligible)
}

async function configureActionForTab(tab) {
    if (!tab || !tab.id) {
        return
    }

    let sidePanelEnabled = false

    if (isSynergyUrl(tab.url)) {
        let check = await checkSynergyGradebookTab(tab)
        sidePanelEnabled = Boolean(check.eligible)
    }

    await applyGradebookEligibilityToTab(tab, sidePanelEnabled)
}

async function configureActionForTabId(tabId) {
    try {
        let tab = await chrome.tabs.get(tabId)
        await configureActionForTab(tab)
    } catch (e) {
        // tab might have closed
    }
}

async function configureActionForActiveTabs() {
    try {
        let tabs = await chrome.tabs.query({ active: true })
        for (let i = 0; i < tabs.length; i++) {
            await configureActionForTab(tabs[i])
        }
    } catch (e) {
        console.warn('ACTION_CONFIGURATION_FAILED')
    }
}

async function handleActionClick(tab) {
    if (!tab || !tab.id) {
        return
    }

    if (!isSynergyUrl(tab.url)) {
        await setActionPopupSafe(tab.id, ACTION_POPUP_INFO)
        return
    }

    if (chrome.sidePanel && chrome.sidePanel.open) {
        try {
            // Must be called directly in the user gesture path.
            await chrome.sidePanel.open({ tabId: tab.id })
        } catch (e) {
            console.warn('SIDE_PANEL_OPEN_FAILED')
        }
    }

    // Re-validate tab eligibility after opening attempt so action/panel state stays in sync.
    try {
        await configureActionForTab(tab)
    } catch (e) {
        console.warn('ACTION_TAB_RECHECK_FAILED')
    }
}

async function onTabActivated(activeInfo) {
    try {
        // Leave a tab-specific panel open on its gradebook tab. Chrome hides it
        // on ineligible tabs and restores it when that gradebook tab is active again.
        await configureActionForTabId(activeInfo.tabId)
    } catch (e) {
        console.warn('SIDE_PANEL_TAB_ACTIVATION_UPDATE_FAILED')
    }
}

async function onTabUpdated(tabId, changeInfo, tab) {
    if (!changeInfo || (!Object.prototype.hasOwnProperty.call(changeInfo, 'url') && changeInfo.status !== 'complete')) {
        return
    }
    try {
        await configureActionForTab(tab)
    } catch (e) {
        console.warn('SIDE_PANEL_TAB_UPDATE_FAILED')
    }
}

async function onTabRemoved(tabId, removeInfo) {
    try {
        await finishSidePanelClose(removeInfo && removeInfo.windowId, tabId)
    } catch (e) {
        console.warn('SIDE_PANEL_TAB_STATE_CLEAR_FAILED')
    }
}

async function onSidePanelOpened(info) {
    try {
        await trackOpenSidePanel(info)
    } catch (e) {
        console.warn('SIDE_PANEL_OPEN_STATE_TRACK_FAILED')
    }
}

async function onSidePanelClosed(info) {
    try {
        await finishSidePanelClose(info && info.windowId, info && info.tabId)
    } catch (e) {
        console.warn('SIDE_PANEL_CLOSE_STATE_CLEAR_FAILED')
    }
}

async function migrateLegacyMissingPreference() {
    let items = await chrome.storage.sync.get('missingPref')
    if (items.missingPref === 'score') {
        await chrome.storage.sync.set({ missingPref: 'skip' })
    }
}

async function onRuntimeLifecycle() {
    try {
        await BsdPrivateData.initialize()
    } catch (e) {
        console.warn('PRIVATE_DATA_INITIALIZATION_FAILED')
    }
    try {
        await migrateLegacyMissingPreference()
    } catch (e) {
        console.warn('SETTINGS_MIGRATION_FAILED')
    }
    await configureActionForActiveTabs()
}



// function get_rubric_id_from_scores(scores) {
//     // assuming multiple scores
//     return scores[0].rubric_id
// }

function bg_syn_update(score, synergy_id, row_index, col_index) {
    function normalizeScoreEntryValue(value) {
        let tokens = String(value == null ? '' : value)
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase()
            .split(' ')
            .filter(Boolean)
            .filter((token) => token !== '!' && token !== '!EX')

        // Synergy persists the Mi comment's assignment value as a 0.49 score.
        if (tokens.length === 2 && tokens.includes('MI')) {
            let scoreToken = tokens.find((token) => token !== 'MI')
            if (
                /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(scoreToken) &&
                Math.abs(Number(scoreToken) - 0.49) < 1e-9
            ) {
                return 'MI'
            }
        }

        return tokens.join(' ')
    }

    function normalizeDisplayText(value) {
        return String(value == null ? '' : value)
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
    }

    function isMiSentinelScore(value) {
        let normalized = normalizeDisplayText(value)
        return (
            /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) &&
            Math.abs(Number(normalized) - 0.49) < 1e-9
        )
    }

    function getHeaderTemplateType(headerCell) {
        if (!headerCell) {
            return ''
        }

        let templateNode = headerCell.querySelector('[data-options*="dxTemplate"]')
        let options = String(templateNode ? templateNode.getAttribute('data-options') || '' : '')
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

    function getHeaderCellText(headerCell) {
        if (!headerCell) {
            return ''
        }

        let assignmentTitle = normalizeDisplayText(
            (headerCell.querySelector('.assignment-title span') || {}).textContent || ''
        )
        if (assignmentTitle) {
            return assignmentTitle
        }

        let bandLabel = normalizeDisplayText(
            (headerCell.querySelector('.header-cell.band-cell') || {}).textContent || ''
        )
        if (bandLabel) {
            return bandLabel
        }

        let clean = normalizeDisplayText(headerCell.textContent || '')
        if (clean) {
            return clean
        }

        let ariaLabel = normalizeDisplayText(headerCell.getAttribute('aria-label') || '')
        if (ariaLabel.toLowerCase().startsWith('column ')) {
            ariaLabel = ariaLabel.slice(7).trim()
        }
        return ariaLabel
    }

    function getHeaderBandRanges(headerRows) {
        let ranges = []
        if (!Array.isArray(headerRows) || headerRows.length < 2) {
            return ranges
        }

        let cursor = 0
        Array.from(headerRows[0].querySelectorAll('td[role="columnheader"]')).forEach((cell) => {
            let rowSpan = Number(cell.getAttribute('rowspan') || 1)
            let colSpan = Number(cell.getAttribute('colspan') || 1)
            if (rowSpan >= 2) {
                return
            }

            ranges.push({
                start: cursor,
                end: cursor + colSpan - 1,
                label: getHeaderCellText(cell)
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

    function buildHeaderMetaById(rootDoc) {
        let metaById = {}
        let headerRows = Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table tr'))
        if (headerRows.length === 0) {
            return metaById
        }

        Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table td[role="columnheader"][id]')).forEach((cell) => {
            let id = String(cell.getAttribute('id') || '')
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
            return metaById
        }

        let bandRanges = getHeaderBandRanges(headerRows)
        let leafHeaders = Array.from(
            headerRows[headerRows.length - 1].querySelectorAll('td[role="columnheader"][id]')
        )

        leafHeaders.forEach((cell, leafIndex) => {
            let id = String(cell.getAttribute('id') || '')
            if (!id) {
                return
            }
            if (!metaById[id]) {
                metaById[id] = {
                    leafLabel: getHeaderCellText(cell),
                    bandLabel: '',
                    templateType: getHeaderTemplateType(cell)
                }
            }
            metaById[id].bandLabel = getBandLabelForLeafIndex(leafIndex, bandRanges)
            metaById[id].templateType = getHeaderTemplateType(cell)
        })

        return metaById
    }

    function buildCommentColumnMap(scoreTableEl, rootDoc) {
        let map = {}
        let firstDataRow = Array.from(scoreTableEl.querySelectorAll('tr[aria-rowindex]')).find((rowEl) => {
            return rowEl.querySelector('td[aria-colindex]') !== null
        })
        if (!firstDataRow) {
            return map
        }

        let headerMetaById = buildHeaderMetaById(rootDoc)
        let visibleCols = Array.from(firstDataRow.querySelectorAll('td[aria-colindex]')).map((cell) => {
            let colIndex = String(cell.getAttribute('aria-colindex') || '').trim()
            let headerId = String(cell.getAttribute('aria-describedby') || '').trim()
            let meta = headerMetaById[headerId] || {}
            let leafLabel = normalizeDisplayText(meta.leafLabel || '')
            let bandLabel = normalizeDisplayText(meta.bandLabel || '')
            let templateType = String(meta.templateType || '')
            let isComment = (
                templateType === 'comment' ||
                leafLabel.toLowerCase() === 'cmt' ||
                Boolean(cell.querySelector('.cell-flag.cmt-code'))
            )

            return {
                colIndex: colIndex,
                order: Number(colIndex),
                bandLabel: bandLabel,
                isComment: isComment
            }
        }).filter((column) => column.colIndex)

        let columnsByBand = {}
        visibleCols.forEach((column) => {
            let key = column.bandLabel || ''
            if (!key) {
                return
            }
            if (!columnsByBand[key]) {
                columnsByBand[key] = []
            }
            columnsByBand[key].push(column)
        })

        Object.keys(columnsByBand).forEach((key) => {
            let group = columnsByBand[key]
            let commentCols = group.filter((column) => column.isComment)
            if (commentCols.length === 0) {
                return
            }

            group.forEach((column) => {
                if (column.isComment || map[column.colIndex]) {
                    return
                }

                let match = commentCols
                    .filter((commentCol) => commentCol.order > column.order)
                    .sort((a, b) => a.order - b.order)[0]

                if (!match) {
                    match = commentCols
                        .slice()
                        .sort((a, b) => Math.abs(a.order - column.order) - Math.abs(b.order - column.order))[0]
                }

                if (match) {
                    map[column.colIndex] = match.colIndex
                }
            })
        })

        let sortedCols = visibleCols.slice().sort((a, b) => a.order - b.order)
        sortedCols.forEach((column, index) => {
            if (!column.isComment) {
                return
            }

            for (let leftIndex = index - 1; leftIndex >= 0; leftIndex--) {
                let leftColumn = sortedCols[leftIndex]
                if (leftColumn.isComment) {
                    break
                }
                if (!map[leftColumn.colIndex]) {
                    map[leftColumn.colIndex] = column.colIndex
                }
            }
        })

        return map
    }

    function getEditableScoreInput(cellWrap, targetColIndex) {
        let input = cellWrap.querySelector('input')
        if (input) {
            return input
        }

        cellWrap.click()
        input = cellWrap.querySelector('input')
        if (!input) {
            throw new Error(`Column ${targetColIndex} did not expose an input after click.`)
        }

        return input
    }

    function getCellScoreDisplayValue(targetCell) {
        if (!targetCell) {
            return ''
        }

        let scoreNode = targetCell.querySelector('.asgn-cell .score')
        if (scoreNode) {
            return normalizeDisplayText(scoreNode.textContent || '')
        }

        let cellNode = targetCell.querySelector('.asgn-cell')
        if (cellNode) {
            return normalizeDisplayText(cellNode.textContent || '')
        }

        return ''
    }

    function getCellCommentDisplayValue(targetCell) {
        if (!targetCell) {
            return ''
        }

        let commentNode = targetCell.querySelector('.cell-flag.cmt-code')
        return normalizeDisplayText(commentNode ? commentNode.textContent || '' : '')
    }

    function getCellExcusedState(targetCell) {
        return Boolean(targetCell && targetCell.querySelector('.cell-flag.excused'))
    }

    function getCurrentScoreEntry(targetCell, targetRow, targetColIndex, commentColByScoreCol) {
        let scoreValue = getCellScoreDisplayValue(targetCell)
        let commentValue = ''
        let excused = getCellExcusedState(targetCell)
        let commentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (commentColIndex && targetRow) {
            let commentCell = targetRow.querySelector(`td[aria-colindex="${commentColIndex}"]`)
            commentValue = getCellCommentDisplayValue(commentCell)
            excused = excused || getCellExcusedState(commentCell)
        } else {
            commentValue = getCellCommentDisplayValue(targetCell)
        }

        return {
            score: scoreValue,
            comment: commentValue,
            excused: excused
        }
    }

    function scoreEntryValuesMatch(currentEntry, nextValue) {
        let currentValue = normalizeDisplayText(
            [currentEntry.score, currentEntry.comment, currentEntry.excused ? 'ex' : ''].filter(Boolean).join(' ')
        )
        let currentNormalized = normalizeScoreEntryValue(currentValue)
        let nextNormalized = normalizeScoreEntryValue(nextValue)

        // The assignment Cmt cell is shared by all standards. Mi in that cell
        // is only identical when this target standard also stores the 0.49 score.
        if (nextNormalized === 'MI' && !isMiSentinelScore(currentEntry.score)) {
            return false
        }

        return currentNormalized === nextNormalized
    }

    function writeInputValue(input, nextValue) {
        input.value = nextValue
        let EventCtor = (input.ownerDocument && input.ownerDocument.defaultView && input.ownerDocument.defaultView.Event) || Event
        input.dispatchEvent(new EventCtor('input', { bubbles: true }))
        input.dispatchEvent(new EventCtor('change', { bubbles: true }))
        input.blur()
    }

    function clearCompanionMiAssignment(targetCell, targetRow, targetColIndex, nextValue, commentColByScoreCol) {
        if (normalizeScoreEntryValue(nextValue) === 'MI') {
            return false
        }

        let commentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (!commentColIndex || !targetRow) {
            return false
        }

        let commentCell = targetRow.querySelector(`td[aria-colindex="${commentColIndex}"]`)
        if (!commentCell) {
            return false
        }

        let currentScore = getCellScoreDisplayValue(targetCell)
        let currentComment = getCellCommentDisplayValue(commentCell).toUpperCase()
        if (currentComment !== 'MI' && !isMiSentinelScore(currentScore)) {
            return false
        }

        let commentWrap = commentCell.querySelector('div.asgn-cell-wrap')
        if (!commentWrap) {
            return false
        }

        let commentInput = getEditableScoreInput(commentWrap, commentColIndex)
        writeInputValue(commentInput, '! !ex')
        return true
    }

    function applyScoreValue(targetCell, targetRow, nextScore, targetColIndex, commentColByScoreCol) {
        let cellWrap = targetCell.querySelector('div.asgn-cell-wrap')
        if (!cellWrap) {
            throw new Error(`Column ${targetColIndex} is not a score-entry cell.`)
        }

        let nextValue = nextScore == null ? '' : String(nextScore)
        let currentEntry = getCurrentScoreEntry(targetCell, targetRow, targetColIndex, commentColByScoreCol)

        if (scoreEntryValuesMatch(currentEntry, nextValue)) {
            return {
                updated: false,
                skipped_identical: true
            }
        }

        clearCompanionMiAssignment(targetCell, targetRow, targetColIndex, nextValue, commentColByScoreCol)

        let input = getEditableScoreInput(cellWrap, targetColIndex)
        currentEntry = {
            score: normalizeDisplayText(input.value || ''),
            comment: '',
            excused: getCellExcusedState(targetCell)
        }
        let currentCommentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (currentCommentColIndex && targetRow) {
            let commentCell = targetRow.querySelector(`td[aria-colindex="${currentCommentColIndex}"]`)
            currentEntry.comment = getCellCommentDisplayValue(commentCell)
            currentEntry.excused = currentEntry.excused || getCellExcusedState(commentCell)
        } else {
            currentEntry.comment = getCellCommentDisplayValue(targetCell)
        }

        if (scoreEntryValuesMatch(currentEntry, nextValue)) {
            input.blur()
            return {
                updated: false,
                skipped_identical: true
            }
        }

        writeInputValue(input, nextValue)

        return {
            updated: true,
            skipped_identical: false
        }
    }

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

    let hostDoc = null
    let scoreTable = null
    for (let i = 0; i < docs.length; i++) {
        let table = docs[i].querySelector('.dx-datagrid-rowsview table')
        if (table) {
            hostDoc = docs[i]
            scoreTable = table
            break
        }
    }

    if (!hostDoc || !scoreTable) {
        throw new Error('Synergy score table not found in current document/frame.')
    }

    let commentColByScoreCol = buildCommentColumnMap(scoreTable, hostDoc)
    let targetRow = scoreTable.querySelector(`tr[aria-rowindex="${row_index}"]`)
    if (!targetRow) {
        throw new Error('SCORE_ROW_NOT_FOUND')
    }

    let matchedRow = null
    scoreTable.querySelectorAll('tr[aria-rowindex]').forEach((rowEl) => {
        if (matchedRow) {
            return
        }
        let perm = rowEl.querySelector('span.student-perm-id')
        if (perm && String(perm.textContent || '').trim() === String(synergy_id)) {
            matchedRow = rowEl
        }
    })

    if (!matchedRow) {
        throw new Error('SCORE_STUDENT_NOT_FOUND')
    }

    let matchedRowIndex = String(matchedRow.getAttribute('aria-rowindex') || '')
    if (matchedRowIndex !== String(row_index)) {
        throw new Error('SCORE_ROW_MISMATCH')
    }

    let targetCell = targetRow.querySelector(`td[aria-colindex="${col_index}"]`)
    if (!targetCell) {
        throw new Error('SCORE_CELL_NOT_FOUND')
    }

    let writeResult = applyScoreValue(targetCell, targetRow, score, col_index, commentColByScoreCol)

    return {
        ok: true,
        updated: Boolean(writeResult.updated),
        skipped_identical: Boolean(writeResult.skipped_identical)
    }
}

function bg_syn_update_batch(updates) {
    function normalizeScoreEntryValue(value) {
        let tokens = String(value == null ? '' : value)
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase()
            .split(' ')
            .filter(Boolean)
            .filter((token) => token !== '!' && token !== '!EX')

        // Synergy persists the Mi comment's assignment value as a 0.49 score.
        if (tokens.length === 2 && tokens.includes('MI')) {
            let scoreToken = tokens.find((token) => token !== 'MI')
            if (
                /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(scoreToken) &&
                Math.abs(Number(scoreToken) - 0.49) < 1e-9
            ) {
                return 'MI'
            }
        }

        return tokens.join(' ')
    }

    function normalizeDisplayText(value) {
        return String(value == null ? '' : value)
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
    }

    function isMiSentinelScore(value) {
        let normalized = normalizeDisplayText(value)
        return (
            /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) &&
            Math.abs(Number(normalized) - 0.49) < 1e-9
        )
    }

    function getHeaderTemplateType(headerCell) {
        if (!headerCell) {
            return ''
        }

        let templateNode = headerCell.querySelector('[data-options*="dxTemplate"]')
        let options = String(templateNode ? templateNode.getAttribute('data-options') || '' : '')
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

    function getHeaderCellText(headerCell) {
        if (!headerCell) {
            return ''
        }

        let assignmentTitle = normalizeDisplayText(
            (headerCell.querySelector('.assignment-title span') || {}).textContent || ''
        )
        if (assignmentTitle) {
            return assignmentTitle
        }

        let bandLabel = normalizeDisplayText(
            (headerCell.querySelector('.header-cell.band-cell') || {}).textContent || ''
        )
        if (bandLabel) {
            return bandLabel
        }

        let clean = normalizeDisplayText(headerCell.textContent || '')
        if (clean) {
            return clean
        }

        let ariaLabel = normalizeDisplayText(headerCell.getAttribute('aria-label') || '')
        if (ariaLabel.toLowerCase().startsWith('column ')) {
            ariaLabel = ariaLabel.slice(7).trim()
        }
        return ariaLabel
    }

    function getHeaderBandRanges(headerRows) {
        let ranges = []
        if (!Array.isArray(headerRows) || headerRows.length < 2) {
            return ranges
        }

        let cursor = 0
        Array.from(headerRows[0].querySelectorAll('td[role="columnheader"]')).forEach((cell) => {
            let rowSpan = Number(cell.getAttribute('rowspan') || 1)
            let colSpan = Number(cell.getAttribute('colspan') || 1)
            if (rowSpan >= 2) {
                return
            }

            ranges.push({
                start: cursor,
                end: cursor + colSpan - 1,
                label: getHeaderCellText(cell)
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

    function buildHeaderMetaById(rootDoc) {
        let metaById = {}
        let headerRows = Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table tr'))
        if (headerRows.length === 0) {
            return metaById
        }

        Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table td[role="columnheader"][id]')).forEach((cell) => {
            let id = String(cell.getAttribute('id') || '')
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
            return metaById
        }

        let bandRanges = getHeaderBandRanges(headerRows)
        let leafHeaders = Array.from(
            headerRows[headerRows.length - 1].querySelectorAll('td[role="columnheader"][id]')
        )

        leafHeaders.forEach((cell, leafIndex) => {
            let id = String(cell.getAttribute('id') || '')
            if (!id) {
                return
            }
            if (!metaById[id]) {
                metaById[id] = {
                    leafLabel: getHeaderCellText(cell),
                    bandLabel: '',
                    templateType: getHeaderTemplateType(cell)
                }
            }
            metaById[id].bandLabel = getBandLabelForLeafIndex(leafIndex, bandRanges)
            metaById[id].templateType = getHeaderTemplateType(cell)
        })

        return metaById
    }

    function buildCommentColumnMap(scoreTableEl, rootDoc) {
        let map = {}
        let firstDataRow = Array.from(scoreTableEl.querySelectorAll('tr[aria-rowindex]')).find((rowEl) => {
            return rowEl.querySelector('td[aria-colindex]') !== null
        })
        if (!firstDataRow) {
            return map
        }

        let headerMetaById = buildHeaderMetaById(rootDoc)
        let visibleCols = Array.from(firstDataRow.querySelectorAll('td[aria-colindex]')).map((cell) => {
            let colIndex = String(cell.getAttribute('aria-colindex') || '').trim()
            let headerId = String(cell.getAttribute('aria-describedby') || '').trim()
            let meta = headerMetaById[headerId] || {}
            let leafLabel = normalizeDisplayText(meta.leafLabel || '')
            let bandLabel = normalizeDisplayText(meta.bandLabel || '')
            let templateType = String(meta.templateType || '')
            let isComment = (
                templateType === 'comment' ||
                leafLabel.toLowerCase() === 'cmt' ||
                Boolean(cell.querySelector('.cell-flag.cmt-code'))
            )

            return {
                colIndex: colIndex,
                order: Number(colIndex),
                bandLabel: bandLabel,
                isComment: isComment
            }
        }).filter((column) => column.colIndex)

        let columnsByBand = {}
        visibleCols.forEach((column) => {
            let key = column.bandLabel || ''
            if (!key) {
                return
            }
            if (!columnsByBand[key]) {
                columnsByBand[key] = []
            }
            columnsByBand[key].push(column)
        })

        Object.keys(columnsByBand).forEach((key) => {
            let group = columnsByBand[key]
            let commentCols = group.filter((column) => column.isComment)
            if (commentCols.length === 0) {
                return
            }

            group.forEach((column) => {
                if (column.isComment || map[column.colIndex]) {
                    return
                }

                let match = commentCols
                    .filter((commentCol) => commentCol.order > column.order)
                    .sort((a, b) => a.order - b.order)[0]

                if (!match) {
                    match = commentCols
                        .slice()
                        .sort((a, b) => Math.abs(a.order - column.order) - Math.abs(b.order - column.order))[0]
                }

                if (match) {
                    map[column.colIndex] = match.colIndex
                }
            })
        })

        let sortedCols = visibleCols.slice().sort((a, b) => a.order - b.order)
        sortedCols.forEach((column, index) => {
            if (!column.isComment) {
                return
            }

            for (let leftIndex = index - 1; leftIndex >= 0; leftIndex--) {
                let leftColumn = sortedCols[leftIndex]
                if (leftColumn.isComment) {
                    break
                }
                if (!map[leftColumn.colIndex]) {
                    map[leftColumn.colIndex] = column.colIndex
                }
            }
        })

        return map
    }

    function getEditableScoreInput(cellWrap, targetColIndex) {
        let input = cellWrap.querySelector('input')
        if (input) {
            return input
        }

        cellWrap.click()
        input = cellWrap.querySelector('input')
        if (!input) {
            throw new Error(`Column ${targetColIndex} did not expose an input after click.`)
        }

        return input
    }

    function getCellScoreDisplayValue(targetCell) {
        if (!targetCell) {
            return ''
        }

        let scoreNode = targetCell.querySelector('.asgn-cell .score')
        if (scoreNode) {
            return normalizeDisplayText(scoreNode.textContent || '')
        }

        let cellNode = targetCell.querySelector('.asgn-cell')
        if (cellNode) {
            return normalizeDisplayText(cellNode.textContent || '')
        }

        return ''
    }

    function getCellCommentDisplayValue(targetCell) {
        if (!targetCell) {
            return ''
        }

        let commentNode = targetCell.querySelector('.cell-flag.cmt-code')
        return normalizeDisplayText(commentNode ? commentNode.textContent || '' : '')
    }

    function getCellExcusedState(targetCell) {
        return Boolean(targetCell && targetCell.querySelector('.cell-flag.excused'))
    }

    function getCurrentScoreEntry(targetCell, targetRow, targetColIndex, commentColByScoreCol) {
        let scoreValue = getCellScoreDisplayValue(targetCell)
        let commentValue = ''
        let excused = getCellExcusedState(targetCell)
        let commentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (commentColIndex && targetRow) {
            let commentCell = targetRow.querySelector(`td[aria-colindex="${commentColIndex}"]`)
            commentValue = getCellCommentDisplayValue(commentCell)
            excused = excused || getCellExcusedState(commentCell)
        } else {
            commentValue = getCellCommentDisplayValue(targetCell)
        }

        return {
            score: scoreValue,
            comment: commentValue,
            excused: excused
        }
    }

    function scoreEntryValuesMatch(currentEntry, nextValue) {
        let currentValue = normalizeDisplayText(
            [currentEntry.score, currentEntry.comment, currentEntry.excused ? 'ex' : ''].filter(Boolean).join(' ')
        )
        let currentNormalized = normalizeScoreEntryValue(currentValue)
        let nextNormalized = normalizeScoreEntryValue(nextValue)

        // The assignment Cmt cell is shared by all standards. Mi in that cell
        // is only identical when this target standard also stores the 0.49 score.
        if (nextNormalized === 'MI' && !isMiSentinelScore(currentEntry.score)) {
            return false
        }

        return currentNormalized === nextNormalized
    }

    function writeInputValue(input, nextValue) {
        input.value = nextValue
        let EventCtor = (input.ownerDocument && input.ownerDocument.defaultView && input.ownerDocument.defaultView.Event) || Event
        input.dispatchEvent(new EventCtor('input', { bubbles: true }))
        input.dispatchEvent(new EventCtor('change', { bubbles: true }))
        input.blur()
    }

    function clearCompanionMiAssignment(targetCell, targetRow, targetColIndex, nextValue, commentColByScoreCol, clearedCompanionCells) {
        if (normalizeScoreEntryValue(nextValue) === 'MI') {
            return false
        }

        let commentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (!commentColIndex || !targetRow) {
            return false
        }

        let currentScore = getCellScoreDisplayValue(targetCell)
        let commentCell = targetRow.querySelector(`td[aria-colindex="${commentColIndex}"]`)
        if (!commentCell) {
            return false
        }

        let currentComment = getCellCommentDisplayValue(commentCell).toUpperCase()
        if (currentComment !== 'MI' && !isMiSentinelScore(currentScore)) {
            return false
        }

        let rowIndex = String(targetRow.getAttribute('aria-rowindex') || '')
        let companionKey = `${rowIndex}:${commentColIndex}`
        if (clearedCompanionCells && clearedCompanionCells.has(companionKey)) {
            return false
        }

        let commentWrap = commentCell.querySelector('div.asgn-cell-wrap')
        if (!commentWrap) {
            return false
        }

        let commentInput = getEditableScoreInput(commentWrap, commentColIndex)
        writeInputValue(commentInput, '! !ex')
        if (clearedCompanionCells) {
            clearedCompanionCells.add(companionKey)
        }
        return true
    }

    function applyScoreValue(targetCell, targetRow, nextScore, targetColIndex, commentColByScoreCol, clearedCompanionCells) {
        let cellWrap = targetCell.querySelector('div.asgn-cell-wrap')
        if (!cellWrap) {
            throw new Error(`Column ${targetColIndex} is not a score-entry cell.`)
        }

        let nextValue = nextScore == null ? '' : String(nextScore)
        let currentEntry = getCurrentScoreEntry(targetCell, targetRow, targetColIndex, commentColByScoreCol)

        if (scoreEntryValuesMatch(currentEntry, nextValue)) {
            return {
                updated: false,
                skipped_identical: true
            }
        }

        clearCompanionMiAssignment(
            targetCell,
            targetRow,
            targetColIndex,
            nextValue,
            commentColByScoreCol,
            clearedCompanionCells
        )

        let input = getEditableScoreInput(cellWrap, targetColIndex)
        currentEntry = {
            score: normalizeDisplayText(input.value || ''),
            comment: '',
            excused: getCellExcusedState(targetCell)
        }
        let currentCommentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (currentCommentColIndex && targetRow) {
            let commentCell = targetRow.querySelector(`td[aria-colindex="${currentCommentColIndex}"]`)
            currentEntry.comment = getCellCommentDisplayValue(commentCell)
            currentEntry.excused = currentEntry.excused || getCellExcusedState(commentCell)
        } else {
            currentEntry.comment = getCellCommentDisplayValue(targetCell)
        }

        if (scoreEntryValuesMatch(currentEntry, nextValue)) {
            input.blur()
            return {
                updated: false,
                skipped_identical: true
            }
        }

        writeInputValue(input, nextValue)

        return {
            updated: true,
            skipped_identical: false
        }
    }

    let safeUpdates = Array.isArray(updates) ? updates : []
    if (safeUpdates.length === 0) {
        return {
            ok: true,
            updated_count: 0,
            skipped_identical_count: 0,
            failed_count: 0
        }
    }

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

    let hostDoc = null
    let scoreTable = null
    for (let i = 0; i < docs.length; i++) {
        let table = docs[i].querySelector('.dx-datagrid-rowsview table')
        if (table) {
            hostDoc = docs[i]
            scoreTable = table
            break
        }
    }

    if (!hostDoc || !scoreTable) {
        throw new Error('Synergy score table not found in current document/frame.')
    }

    let commentColByScoreCol = buildCommentColumnMap(scoreTable, hostDoc)
    let rowByIndex = {}
    let rowBySynergyId = {}
    scoreTable.querySelectorAll('tr[aria-rowindex]').forEach((rowEl) => {
        let rowIndex = String(rowEl.getAttribute('aria-rowindex') || '')
        if (rowIndex && !rowByIndex[rowIndex]) {
            rowByIndex[rowIndex] = rowEl
        }
        let perm = rowEl.querySelector('span.student-perm-id')
        let synergyId = String((perm && perm.textContent) || '').trim()
        if (synergyId && !rowBySynergyId[synergyId]) {
            rowBySynergyId[synergyId] = rowEl
        }
    })

    let updatedCount = 0
    let skippedIdenticalCount = 0
    let failedCount = 0
    let clearedCompanionCells = new Set()
    safeUpdates.forEach((rawUpdate) => {
        let update = rawUpdate && typeof rawUpdate === 'object' ? rawUpdate : {}
        let score = update.score == null ? '' : String(update.score)
        let synergyId = String(update.synergy_id || '').trim()
        let rowIndex = String(update.row || '').trim()
        let colIndex = String(update.col || '').trim()

        try {
            if (!synergyId || !rowIndex || !colIndex) {
                throw new Error('Batch update entry is missing synergy_id, row, or col.')
            }

            let targetRow = rowByIndex[rowIndex]
            if (!targetRow) {
                throw new Error('SCORE_ROW_NOT_FOUND')
            }

            let matchedRow = rowBySynergyId[synergyId]
            if (!matchedRow) {
                throw new Error('SCORE_STUDENT_NOT_FOUND')
            }

            let matchedRowIndex = String(matchedRow.getAttribute('aria-rowindex') || '')
            if (matchedRowIndex !== rowIndex) {
                throw new Error('SCORE_ROW_MISMATCH')
            }

            let targetCell = targetRow.querySelector(`td[aria-colindex="${colIndex}"]`)
            if (!targetCell) {
                throw new Error('SCORE_CELL_NOT_FOUND')
            }

            let writeResult = applyScoreValue(
                targetCell,
                targetRow,
                score,
                colIndex,
                commentColByScoreCol,
                clearedCompanionCells
            )
            if (writeResult.updated) {
                updatedCount++
            } else if (writeResult.skipped_identical) {
                skippedIdenticalCount++
            }
        } catch (e) {
            failedCount++
        }
    })

    return {
        ok: true,
        updated_count: updatedCount,
        skipped_identical_count: skippedIdenticalCount,
        failed_count: failedCount
    }
}

function bg_syn_get_score_table_preview(colIndexes) {
    function normalizeDisplayText(value) {
        return String(value == null ? '' : value)
            .replace(/\u00a0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
    }

    function getHeaderTemplateType(headerCell) {
        if (!headerCell) {
            return ''
        }

        let templateNode = headerCell.querySelector('[data-options*="dxTemplate"]')
        let options = String(templateNode ? templateNode.getAttribute('data-options') || '' : '')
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

    function getHeaderCellText(headerCell) {
        if (!headerCell) {
            return ''
        }

        let assignmentTitle = normalizeDisplayText(
            (headerCell.querySelector('.assignment-title span') || {}).textContent || ''
        )
        if (assignmentTitle) {
            return assignmentTitle
        }

        let bandLabel = normalizeDisplayText(
            (headerCell.querySelector('.header-cell.band-cell') || {}).textContent || ''
        )
        if (bandLabel) {
            return bandLabel
        }

        let clean = normalizeDisplayText(headerCell.textContent || '')
        if (clean) {
            return clean
        }

        let ariaLabel = normalizeDisplayText(headerCell.getAttribute('aria-label') || '')
        if (ariaLabel.toLowerCase().startsWith('column ')) {
            ariaLabel = ariaLabel.slice(7).trim()
        }
        return ariaLabel
    }

    function getHeaderBandRanges(headerRows) {
        let ranges = []
        if (!Array.isArray(headerRows) || headerRows.length < 2) {
            return ranges
        }

        let cursor = 0
        Array.from(headerRows[0].querySelectorAll('td[role="columnheader"]')).forEach((cell) => {
            let rowSpan = Number(cell.getAttribute('rowspan') || 1)
            let colSpan = Number(cell.getAttribute('colspan') || 1)
            if (rowSpan >= 2) {
                return
            }

            ranges.push({
                start: cursor,
                end: cursor + colSpan - 1,
                label: getHeaderCellText(cell)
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

    function buildHeaderMetaById(rootDoc) {
        let metaById = {}
        let headerRows = Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table tr'))
        if (headerRows.length === 0) {
            return metaById
        }

        Array.from(rootDoc.querySelectorAll('.dx-datagrid-headers table td[role="columnheader"][id]')).forEach((cell) => {
            let id = String(cell.getAttribute('id') || '')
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
            return metaById
        }

        let bandRanges = getHeaderBandRanges(headerRows)
        let leafHeaders = Array.from(
            headerRows[headerRows.length - 1].querySelectorAll('td[role="columnheader"][id]')
        )

        leafHeaders.forEach((cell, leafIndex) => {
            let id = String(cell.getAttribute('id') || '')
            if (!id) {
                return
            }
            if (!metaById[id]) {
                metaById[id] = {
                    leafLabel: getHeaderCellText(cell),
                    bandLabel: '',
                    templateType: getHeaderTemplateType(cell)
                }
            }
            metaById[id].bandLabel = getBandLabelForLeafIndex(leafIndex, bandRanges)
            metaById[id].templateType = getHeaderTemplateType(cell)
        })

        return metaById
    }

    function buildCommentColumnMap(scoreTableEl, rootDoc) {
        let map = {}
        let firstDataRow = Array.from(scoreTableEl.querySelectorAll('tr[aria-rowindex]')).find((rowEl) => {
            return rowEl.querySelector('td[aria-colindex]') !== null
        })
        if (!firstDataRow) {
            return map
        }

        let headerMetaById = buildHeaderMetaById(rootDoc)
        let visibleCols = Array.from(firstDataRow.querySelectorAll('td[aria-colindex]')).map((cell) => {
            let colIndex = String(cell.getAttribute('aria-colindex') || '').trim()
            let headerId = String(cell.getAttribute('aria-describedby') || '').trim()
            let meta = headerMetaById[headerId] || {}
            let leafLabel = normalizeDisplayText(meta.leafLabel || '')
            let bandLabel = normalizeDisplayText(meta.bandLabel || '')
            let templateType = String(meta.templateType || '')
            let isComment = (
                templateType === 'comment' ||
                leafLabel.toLowerCase() === 'cmt' ||
                Boolean(cell.querySelector('.cell-flag.cmt-code'))
            )

            return {
                colIndex: colIndex,
                order: Number(colIndex),
                bandLabel: bandLabel,
                isComment: isComment
            }
        }).filter((column) => column.colIndex)

        let columnsByBand = {}
        visibleCols.forEach((column) => {
            let key = column.bandLabel || ''
            if (!key) {
                return
            }
            if (!columnsByBand[key]) {
                columnsByBand[key] = []
            }
            columnsByBand[key].push(column)
        })

        Object.keys(columnsByBand).forEach((key) => {
            let group = columnsByBand[key]
            let commentCols = group.filter((column) => column.isComment)
            if (commentCols.length === 0) {
                return
            }

            group.forEach((column) => {
                if (column.isComment || map[column.colIndex]) {
                    return
                }

                let match = commentCols
                    .filter((commentCol) => commentCol.order > column.order)
                    .sort((a, b) => a.order - b.order)[0]

                if (!match) {
                    match = commentCols
                        .slice()
                        .sort((a, b) => Math.abs(a.order - column.order) - Math.abs(b.order - column.order))[0]
                }

                if (match) {
                    map[column.colIndex] = match.colIndex
                }
            })
        })

        let sortedCols = visibleCols.slice().sort((a, b) => a.order - b.order)
        sortedCols.forEach((column, index) => {
            if (!column.isComment) {
                return
            }

            for (let leftIndex = index - 1; leftIndex >= 0; leftIndex--) {
                let leftColumn = sortedCols[leftIndex]
                if (leftColumn.isComment) {
                    break
                }
                if (!map[leftColumn.colIndex]) {
                    map[leftColumn.colIndex] = column.colIndex
                }
            }
        })

        return map
    }

    function getCellScoreDisplayValue(targetCell) {
        if (!targetCell) {
            return null
        }

        let scoreNode = targetCell.querySelector('.asgn-cell .score')
        if (scoreNode) {
            return normalizeDisplayText(scoreNode.textContent || '')
        }

        let cellNode = targetCell.querySelector('.asgn-cell')
        if (cellNode) {
            let text = normalizeDisplayText(cellNode.textContent || '')
            if (text) {
                return text
            }
        }

        return ''
    }

    function getCellCommentDisplayValue(targetCell) {
        if (!targetCell) {
            return ''
        }

        let commentNode = targetCell.querySelector('.cell-flag.cmt-code')
        return normalizeDisplayText(commentNode ? commentNode.textContent || '' : '')
    }

    function getCellExcusedState(targetCell) {
        return Boolean(targetCell && targetCell.querySelector('.cell-flag.excused'))
    }

    function getCellPreviewValue(targetCell, targetRow, targetColIndex, commentColByScoreCol) {
        if (!targetCell) {
            return null
        }

        let scoreValue = getCellScoreDisplayValue(targetCell)
        let commentValue = ''
        let excused = getCellExcusedState(targetCell)
        let commentColIndex = String(commentColByScoreCol[String(targetColIndex).trim()] || '').trim()
        if (commentColIndex && targetRow) {
            let commentCell = targetRow.querySelector(`td[aria-colindex="${commentColIndex}"]`)
            commentValue = getCellCommentDisplayValue(commentCell)
            excused = excused || getCellExcusedState(commentCell)
        } else {
            commentValue = getCellCommentDisplayValue(targetCell)
        }

        return {
            score: scoreValue,
            comment: commentValue,
            excused: excused
        }
    }

    let wantedCols = Array.isArray(colIndexes)
        ? Array.from(new Set(colIndexes.map((value) => String(value || '').trim()).filter(Boolean)))
        : []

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

    let hostDoc = null
    let scoreTable = null
    for (let i = 0; i < docs.length; i++) {
        let table = docs[i].querySelector('.dx-datagrid-rowsview table')
        if (table) {
            hostDoc = docs[i]
            scoreTable = table
            break
        }
    }

    if (!hostDoc || !scoreTable) {
        throw new Error('Synergy score table not found in current document/frame.')
    }

    let commentColByScoreCol = buildCommentColumnMap(scoreTable, hostDoc)
    let cellsByStudentId = {}
    scoreTable.querySelectorAll('tr[aria-rowindex]').forEach((rowEl) => {
        let perm = rowEl.querySelector('span.student-perm-id')
        let synergyId = String((perm && perm.textContent) || '').trim()
        if (!synergyId) {
            return
        }

        let rowCells = {}
        wantedCols.forEach((colIndex) => {
            let targetCell = rowEl.querySelector(`td[aria-colindex="${colIndex}"]`)
            if (!targetCell) {
                return
            }
            rowCells[colIndex] = getCellPreviewValue(targetCell, rowEl, colIndex, commentColByScoreCol)
        })
        cellsByStudentId[synergyId] = rowCells
    })

    return {
        ok: true,
        colIndexes: wantedCols,
        cellsByStudentId: cellsByStudentId
    }
}

async function handleGradebookEligibilityChanged(request, sender, sendResponse) {
    try {
        let tab = sender && sender.tab ? sender.tab : null
        if (!tab) {
            sendResponse({ ok: false, error: 'No Synergy tab was attached to the eligibility update.' })
            return
        }
        await applyGradebookEligibilityToTab(tab, Boolean(request.eligible))
        sendResponse({ ok: true })
    } catch (e) {
        console.warn('GRADEBOOK_ELIGIBILITY_UPDATE_FAILED')
        sendResponse({ ok: false, error: 'Could not update the gradebook side-panel state.' })
    }
}

function isTrustedSynergySender(sender) {
    return Boolean(
        sender &&
        sender.id === chrome.runtime.id &&
        sender.tab &&
        Number.isInteger(sender.tab.id) &&
        isSynergyUrl(sender.tab.url)
    )
}

function isTrustedSidePanelSender(sender) {
    return Boolean(
        sender &&
        sender.id === chrome.runtime.id &&
        sender.url === chrome.runtime.getURL(SIDEPANEL_PATH)
    )
}

function isValidInjectionUpdate(update) {
    return Boolean(
        update && typeof update === 'object' &&
        String(update.synergy_id || '').length > 0 && String(update.synergy_id || '').length <= 128 &&
        /^\d{1,6}$/.test(String(update.row || '')) &&
        /^\d{1,5}$/.test(String(update.col || '')) &&
        String(update.score == null ? '' : update.score).length <= 64
    )
}

function findSuccessfulInjectionResult(injectionResults) {
    let results = Array.isArray(injectionResults) ? injectionResults : []
    for (let i = 0; i < results.length; i++) {
        if (results[i] && results[i].result && results[i].result.ok) {
            return results[i].result
        }
    }
    return null
}

async function handleSingleInjection(request, sender, sendResponse) {
    if (!isValidInjectionUpdate(request)) {
        sendResponse({ ok: false, error: 'Invalid score update request.' })
        return
    }
    try {
        let injectionResults = await chrome.scripting.executeScript({
            world: 'MAIN',
            args: [request.score, request.synergy_id, request.row, request.col],
            target: { tabId: sender.tab.id },
            func: bg_syn_update
        })
        let successfulResult = findSuccessfulInjectionResult(injectionResults)
        sendResponse(successfulResult
            ? { ok: true, result: successfulResult }
            : { ok: false, error: 'No editable score cell was updated.' })
    } catch (e) {
        console.warn('SYNERGY_SCORE_INJECTION_FAILED')
        sendResponse({ ok: false, error: 'Score update failed.' })
    }
}

async function handleBatchInjection(request, sender, sendResponse) {
    let updates = Array.isArray(request.updates) ? request.updates : []
    if (updates.length === 0 || updates.length > 2000 || !updates.every(isValidInjectionUpdate)) {
        sendResponse({ ok: false, error: 'Invalid batch score update request.' })
        return
    }
    try {
        let injectionResults = await chrome.scripting.executeScript({
            world: 'MAIN',
            args: [updates],
            target: { tabId: sender.tab.id },
            func: bg_syn_update_batch
        })
        let successfulResult = findSuccessfulInjectionResult(injectionResults)
        sendResponse(successfulResult
            ? { ok: true, result: successfulResult }
            : { ok: false, error: 'No editable score cells were updated.' })
    } catch (e) {
        console.warn('SYNERGY_BATCH_INJECTION_FAILED')
        sendResponse({ ok: false, error: 'Batch score update failed.' })
    }
}

async function handleScorePreview(request, sender, sendResponse) {
    let colIndexes = Array.isArray(request.colIndexes)
        ? request.colIndexes.map((value) => String(value)).filter((value) => /^\d{1,5}$/.test(value)).slice(0, 500)
        : []
    try {
        let injectionResults = await chrome.scripting.executeScript({
            world: 'MAIN',
            args: [colIndexes],
            target: { tabId: sender.tab.id },
            func: bg_syn_get_score_table_preview
        })
        let successfulResult = findSuccessfulInjectionResult(injectionResults)
        sendResponse(successfulResult
            ? { ok: true, result: successfulResult }
            : { ok: false, error: 'Could not inspect visible Synergy score cells.' })
    } catch (e) {
        console.warn('SYNERGY_SCORE_PREVIEW_FAILED')
        sendResponse({ ok: false, error: 'Could not inspect visible Synergy score cells.' })
    }
}

async function handlePrivateDataClear(sendResponse) {
    try {
        let generation = await BsdPrivateData.clearPrivateData()
        sendResponse({ ok: true, generation: generation })
    } catch (e) {
        console.warn('PRIVATE_DATA_CLEAR_FAILED')
        sendResponse({ ok: false, error: 'Private session data could not be cleared.' })
    }
}

function mainListener(request, sender, sendResponse) {
    if (!request || typeof request !== 'object' || request.to !== 'background.js') {
        return false
    }

    if (request.from === 'sidepanel.js' && request.title === 'clear_private_session_data') {
        if (!isTrustedSidePanelSender(sender)) {
            sendResponse({ ok: false, error: 'Untrusted clear request.' })
            return false
        }
        void handlePrivateDataClear(sendResponse)
        return true
    }

    if (request.from !== 'synergy.js' || !isTrustedSynergySender(sender)) {
        return false
    }

    if (request.title === 'gradebook_eligibility_changed') {
        void handleGradebookEligibilityChanged(request, sender, sendResponse)
        return true
    }
    if (request.title === 'inject') {
        void handleSingleInjection(request, sender, sendResponse)
        return true
    }
    if (request.title === 'inject_batch') {
        void handleBatchInjection(request, sender, sendResponse)
        return true
    }
    if (request.title === 'get_score_table_preview') {
        void handleScorePreview(request, sender, sendResponse)
        return true
    }
    return false
}

if (!chrome.runtime.onMessage.hasListener(mainListener)) {
    chrome.runtime.onMessage.addListener(mainListener)
}

if (!chrome.action.onClicked.hasListener(handleActionClick)) {
    chrome.action.onClicked.addListener(handleActionClick)
}

if (!chrome.tabs.onActivated.hasListener(onTabActivated)) {
    chrome.tabs.onActivated.addListener(onTabActivated)
}

if (!chrome.tabs.onUpdated.hasListener(onTabUpdated)) {
    chrome.tabs.onUpdated.addListener(onTabUpdated)
}

if (!chrome.tabs.onRemoved.hasListener(onTabRemoved)) {
    chrome.tabs.onRemoved.addListener(onTabRemoved)
}

if (!chrome.sidePanel.onOpened.hasListener(onSidePanelOpened)) {
    chrome.sidePanel.onOpened.addListener(onSidePanelOpened)
}

if (chrome.sidePanel.onClosed && !chrome.sidePanel.onClosed.hasListener(onSidePanelClosed)) {
    chrome.sidePanel.onClosed.addListener(onSidePanelClosed)
}

if (!chrome.runtime.onInstalled.hasListener(onRuntimeLifecycle)) {
    chrome.runtime.onInstalled.addListener(onRuntimeLifecycle)
}

if (!chrome.runtime.onStartup.hasListener(onRuntimeLifecycle)) {
    chrome.runtime.onStartup.addListener(onRuntimeLifecycle)
}

onRuntimeLifecycle()

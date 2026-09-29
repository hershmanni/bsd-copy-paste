const test = require('node:test')
const assert = require('node:assert/strict')
const synergyClear = require('../helpers/synergy_helpers.js')

function cell(colIndex, overrides = {}) {
    return {
        colIndex: String(colIndex),
        editable: overrides.editable !== false,
        hasScore: Boolean(overrides.hasScore),
        hasComment: Boolean(overrides.hasComment),
        hasExcused: Boolean(overrides.hasExcused),
        scoreValue: overrides.scoreValue || (overrides.hasScore ? '3' : ''),
        commentValue: overrides.commentValue || (overrides.hasComment ? 'Mi' : '')
    }
}

test('clear helper clears a populated companion assignment before its score', () => {
    let cells = [
        cell(4, { hasScore: true }),
        cell(5, { hasComment: true }),
        cell(6),
        cell(7),
        cell(8)
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), ['5', '4'])
})

test('clear helper targets the assignment cell for a comment-only assignment', () => {
    let cells = [
        cell(4),
        cell(5, { hasComment: true }),
        cell(6),
        cell(7),
        cell(8)
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), ['5'])
})

test('clear helper targets the assignment cell for an excused-only assignment', () => {
    let cells = [
        cell(4),
        cell(5, { hasExcused: true }),
        cell(6),
        cell(7),
        cell(8)
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), ['5'])
})

test('clear helper does not target a score cell twice when it also contains an excused flag', () => {
    let cells = [cell(4, { hasScore: true, hasExcused: true })]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, {}), ['4'])
})

test('clear helper clears one shared companion assignment before all populated scores', () => {
    let cells = [
        cell(4),
        cell(5),
        cell(6, { hasScore: true }),
        cell(7, { hasScore: true }),
        cell(8, { hasComment: true })
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), ['8', '6', '7'])
})

test('clear helper clears a blank companion assignment before a Mi sentinel score', () => {
    let cells = [
        cell(4, { hasScore: true, scoreValue: '0.49' }),
        cell(5),
        cell(6),
        cell(7),
        cell(8)
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), ['5', '4'])
    assert.equal(synergyClear.isMiSentinelScore('.490'), true)
    assert.equal(synergyClear.isMiSentinelScore('0.5'), false)
})

test('clear helper maps a blank Cmt cell from its no-score header template', () => {
    function header(id, templateType, label) {
        return {
            textContent: label,
            getAttribute(name) {
                if (name === 'id') return id
                if (name === 'rowspan' || name === 'colspan') return '1'
                if (name === 'aria-label') return `Column ${label}`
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

    let scoreHeader = header('header-4', 'standardsHeaderTemplate', 'Synthetic standard')
    let commentHeader = header('header-5', 'assignmentHeaderNoScoreEntryTemplate', 'Cmt')
    let bandHeader = header('band', '', 'Synthetic assignment')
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
    let dataCells = [
        {
            getAttribute(name) {
                if (name === 'aria-colindex') return '4'
                if (name === 'aria-describedby') return 'header-4'
                return ''
            },
            querySelector() { return null }
        },
        {
            getAttribute(name) {
                if (name === 'aria-colindex') return '5'
                if (name === 'aria-describedby') return 'header-5'
                return ''
            },
            querySelector() { return null }
        }
    ]
    let dataRow = {
        querySelector() { return dataCells[0] },
        querySelectorAll() { return dataCells }
    }
    let scoreTable = {
        querySelectorAll() { return [dataRow] }
    }
    let hostDoc = {
        querySelectorAll(selector) {
            if (selector === '.dx-datagrid-headers table tr') return headerRows
            if (selector === '.dx-datagrid-headers table td[role="columnheader"][id]') {
                return [scoreHeader, commentHeader]
            }
            return []
        }
    }

    let map = synergyClear.buildCommentColumnMap(scoreTable, hostDoc)
    assert.equal(map['4'], '5')
})

test('clear helper recognizes Synergy excused markup when the comment text is blank', () => {
    let wrap = {
        classList: {
            contains() { return false }
        }
    }
    let excusedCell = {
        getAttribute(name) {
            return name === 'aria-colindex' ? '5' : ''
        },
        querySelector(selector) {
            if (selector === 'div.asgn-cell-wrap') return wrap
            if (selector === '.cell-flag.excused') return { textContent: 'e' }
            return null
        }
    }
    let row = {
        querySelector(selector) {
            return selector === 'td[aria-colindex]' ? excusedCell : null
        },
        querySelectorAll(selector) {
            return selector === 'td[aria-colindex]' ? [excusedCell] : []
        }
    }
    let scoreTable = {
        querySelectorAll(selector) {
            return selector === 'tr[aria-rowindex]' ? [row] : []
        }
    }
    let hostDoc = {
        querySelectorAll() {
            return []
        }
    }

    assert.deepEqual(synergyClear.collectClearTargets(scoreTable, hostDoc), [wrap])
})

test('clear helper skips blank and non-editable cells', () => {
    let cells = [
        cell(4),
        cell(5),
        cell(6, { hasScore: true, editable: false }),
        cell(7),
        cell(8)
    ]

    assert.deepEqual(synergyClear.chooseClearColumnIndexes(cells, { 4: '5', 6: '8', 7: '8' }), [])
    assert.equal(synergyClear.CLEAR_TOKEN, '! !ex')
})

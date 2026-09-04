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

test('shared score conversion engine loads before every consumer', () => {
    let manifest = JSON.parse(read('manifest.json'))
    let synergyScripts = manifest.content_scripts[0].js
    assert.ok(synergyScripts.indexOf('scripts/score-conversion.js') < synergyScripts.indexOf('scripts/synergy.js'))

    assertOrder(read('sidepanel.html'), 'scripts/score-conversion.js', 'scripts/sidepanel.js', 'sidepanel.html')
    assertOrder(read('options.html'), 'scripts/score-conversion.js', 'scripts/options.js', 'options.html')

    let popup = read('scripts/popup.js')
    let injectionOrder = "'scripts/jquery-3.6.3.min.js', 'scripts/score-conversion.js', 'scripts/synergy.js'"
    assert.equal(popup.split(injectionOrder).length - 1, 2)

    let background = read('scripts/background.js')
    assert.match(background, /^importScripts\('score-conversion\.js'\)/)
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

test('paste and preview consumers both use the shared prepared-row pipeline', () => {
    let synergy = read('scripts/synergy.js')
    let sidepanel = read('scripts/sidepanel.js')
    assert.ok(synergy.includes('BsdScoreConversion.preparePasteRows({'))
    assert.ok(sidepanel.includes('BsdScoreConversion.preparePasteRows({'))
    assert.ok(synergy.includes('request.settingsSnapshot'))
    assert.ok(sidepanel.includes('settingsSnapshot: mapperState.settingsSnapshot'))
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

test('mapper surfaces use one compact Settings entry point', () => {
    let sidepanelHtml = read('sidepanel.html')
    let synergy = read('scripts/synergy.js')
    let settingsHtml = read('options.html')

    ;[sidepanelHtml, synergy].forEach((surface) => {
        assert.ok(surface.includes('aria-label="Settings"'))
        assert.ok(surface.includes('>⚙</span>'))
        assertOrder(surface, 'id="bsd-paste-all"', 'id="bsd-open-options"', 'mapper actions')
        assert.equal(surface.includes('bsd-round-up-from'), false)
        assert.equal(surface.includes('bsd-missing-pref'), false)
    })
    assert.ok(settingsHtml.includes('BSD Grade Sync Settings'))
    assert.ok(settingsHtml.includes('id="amount"'))
    assert.ok(settingsHtml.includes('id="missing"'))
    assert.ok(settingsHtml.includes('Score conversion rules'))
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

test('legacy behavior-target conversion identifiers are absent from executable sources', () => {
    let obsoleteTargetMarker = ['B', 'L', 'T'].join('')
    let obsoleteConverterName = ['use', 'cgr'].join('_')
    let executable = [
        'scripts/background.js',
        'scripts/options.js',
        'scripts/popup.js',
        'scripts/sidepanel.js',
        'scripts/synergy.js',
        'scripts/score-conversion.js'
    ].map(read).join('\n')

    assert.equal(executable.includes(obsoleteTargetMarker), false)
    assert.equal(executable.includes(obsoleteConverterName), false)
    assert.equal(executable.includes('N !ex" or "R !ex'), false)
})

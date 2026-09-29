const test = require('node:test')
const assert = require('node:assert/strict')
const scoreConversion = require('../scripts/score-conversion.js')

function snapshot(config = scoreConversion.getDefaultConfig(), overrides = {}) {
    let result = scoreConversion.createSettingsSnapshot({
        roundUpFrom: overrides.roundUpFrom == null ? 0.5 : overrides.roundUpFrom,
        missingPref: overrides.missingPref || 'skip',
        scoreConversionConfig: config
    })
    assert.equal(result.ok, true, result.error)
    return result.snapshot
}

function score(value, outcomeName = 'SEC.SFS.COLLABORATION', settings = snapshot(), flags = {}) {
    return scoreConversion.formatScoreRecord({ score: value, ...flags }, outcomeName, settings)
}

test('default BSD rule has exact E/G/P/I boundaries including numeric zero', () => {
    let defaultRule = scoreConversion.getDefaultConfig().rules[0]
    assert.equal(defaultRule.label, 'BSD Skills for Success Grading Conversions')
    assert.deepEqual(defaultRule.conversion.bands, [
        { upperInclusive: 1, output: 'E' },
        { upperInclusive: 2, output: 'G' },
        { upperInclusive: 3, output: 'P' },
        { upperInclusive: 4, output: 'I' }
    ])
    assert.equal(defaultRule.conversion.otherwise, 'I')

    const cases = [
        [-10, 'E'], [0, 'E'], [1, 'E'], [1.0001, 'G'], [2, 'G'],
        [2.0001, 'P'], [3, 'P'], [3.0001, 'I'], [4, 'I'], [10, 'I']
    ]
    cases.forEach(([input, expected]) => {
        let result = score(input)
        assert.equal(result.status, 'paste')
        assert.equal(result.convertedValue, expected)
        assert.equal(result.value, `${expected} ! !ex`)
        assert.equal(result.rule.id, 'bsd-sec-sfs-default')
    })
})

test('all matcher modes are case-insensitive and trim outcome names', () => {
    const rules = [
        ['starts_with', 'SEC.', ' sec.target '],
        ['contains', '.SFS.', 'x.sfs.target'],
        ['ends_with', '.FINAL', 'x.final '],
        ['exact', 'SEC.SFS', ' sec.sfs ']
    ]
    rules.forEach(([operator, wanted, outcome]) => {
        let rule = {
            id: `rule-${operator}`,
            label: operator,
            enabled: true,
            match: { operator, value: wanted },
            conversion: {
                type: 'continuous_to_discrete_text',
                bands: [{ upperExclusive: 2, output: 'L' }],
                otherwise: 'H'
            }
        }
        let config = { schemaVersion: 1, rules: [rule] }
        assert.equal(scoreConversion.findMatchingRule(outcome, scoreConversion.validateConfig(config).config).id, rule.id)
    })
})

test('first enabled matching rule wins and disabled rules are ignored', () => {
    let config = scoreConversion.validateConfig({
        schemaVersion: 1,
        rules: [
            {
                id: 'disabled', label: 'Disabled', enabled: false,
                match: { operator: 'contains', value: 'SEC' },
                conversion: { type: 'continuous_to_discrete_text', bands: [{ upperExclusive: 2, output: 'X' }], otherwise: 'X' }
            },
            {
                id: 'first', label: 'First', enabled: true,
                match: { operator: 'starts_with', value: 'SEC' },
                conversion: { type: 'continuous_to_discrete_text', bands: [{ upperExclusive: 2, output: 'A' }], otherwise: 'B' }
            },
            {
                id: 'second', label: 'Second', enabled: true,
                match: { operator: 'exact', value: 'SEC.SFS' },
                conversion: { type: 'continuous_to_discrete_text', bands: [{ upperExclusive: 2, output: 'C' }], otherwise: 'D' }
            }
        ]
    }).config
    assert.equal(score(4, 'SEC.SFS', snapshot(config)).convertedValue, 'B')
    assert.equal(scoreConversion.getShadowWarnings(config).length, 1)
})

test('unmatched outcomes retain legacy rounding while legacy score preferences skip zero', () => {
    let settings = snapshot({ schemaVersion: 1, rules: [] }, { missingPref: 'score' })
    assert.equal(score(2.49, 'OTHER', settings).value, '2 ! !ex')
    assert.equal(score(2.5, 'OTHER', settings).value, '3 ! !ex')
    assert.equal(score(0.4, 'OTHER', settings).status, 'skip')
    assert.equal(settings.missingPref, 'skip')
})

test('missing-score handling supports only comment and skip without changing matched numeric zero', () => {
    let commentSettings = snapshot(undefined, { missingPref: 'comment' })
    let skipSettings = snapshot(undefined, { missingPref: 'skip' })
    let emptyRules = { schemaVersion: scoreConversion.CONFIG_SCHEMA_VERSION, rules: [] }
    let commentFallback = snapshot(emptyRules, { missingPref: 'comment' })
    let skipFallback = snapshot(emptyRules, { missingPref: 'skip' })

    ;[
        score('', 'SEC.SFS', commentSettings),
        score(4, 'SEC.SFS', commentSettings, { missing: true }),
        score(0.4, 'OTHER', commentFallback)
    ].forEach((result) => {
        assert.equal(result.status, 'paste')
        assert.equal(result.value, 'mi !ex')
    })

    ;[
        score('', 'SEC.SFS', skipSettings),
        score(4, 'SEC.SFS', skipSettings, { missing: true }),
        score(0.4, 'OTHER', skipFallback)
    ].forEach((result) => assert.equal(result.status, 'skip'))

    assert.equal(score(0, 'SEC.SFS', commentSettings).value, 'E ! !ex')
    assert.equal(score(0, 'SEC.SFS', skipSettings).value, 'E ! !ex')
    assert.equal(scoreConversion.normalizeMissingPref('score', 'comment'), 'skip')
    assert.equal(scoreConversion.normalizeMissingPref('unknown', 'comment'), 'skip')
})

test('missing and status precedence are deterministic', () => {
    let settings = snapshot(undefined, { missingPref: 'comment' })
    assert.equal(score(4, 'SEC.SFS', settings, { excused: true, missing: true }).value, '! ex')
    assert.equal(score(4, 'SEC.SFS', settings, { missing: true }).value, 'mi !ex')
    assert.equal(score('', 'SEC.SFS', settings).value, 'mi !ex')
    assert.equal(score(4, 'SEC.SFS', settings, { late: true }).value, 'I la !ex')
    assert.equal(score(0, 'SEC.SFS', settings, { missing: true }).value, 'mi !ex')
})

test('late markers are applied after every default discrete conversion', () => {
    const cases = [[1, 'E'], [2, 'G'], [3, 'P'], [4, 'I']]
    cases.forEach(([input, output]) => {
        assert.equal(score(input, 'SEC.SFS', snapshot(), { late: true }).value, `${output} la !ex`)
    })
})

test('continuous rescale clamps, inverts, extrapolates, and formats precision', () => {
    let rule = {
        id: 'rescale', label: 'Rescale', enabled: true,
        match: { operator: 'exact', value: 'SCALE' },
        conversion: {
            type: 'continuous_to_continuous', inputMin: 0, inputMax: 4,
            outputStart: 100, outputEnd: 0, clamp: true, decimalPlaces: 2
        }
    }
    let settings = snapshot({ schemaVersion: 1, rules: [rule] })
    assert.equal(score(0, 'SCALE', settings).convertedValue, 100)
    assert.equal(score(2, 'SCALE', settings).convertedValue, 50)
    assert.equal(score(5, 'SCALE', settings).convertedValue, 0)
    rule.conversion.clamp = false
    settings = snapshot({ schemaVersion: 1, rules: [rule] })
    assert.equal(score(5, 'SCALE', settings).convertedValue, -25)

    rule.conversion = {
        type: 'continuous_to_continuous', inputMin: 0, inputMax: 4,
        outputStart: -0, outputEnd: -4, clamp: true, decimalPlaces: 3
    }
    settings = snapshot({ schemaVersion: 1, rules: [rule] })
    assert.equal(Object.is(score(0, 'SCALE', settings).convertedValue, -0), false)
})

test('continuous rescale rejects malformed flags, overflowing ranges, and non-finite results', () => {
    let rule = {
        id: 'rescale', label: 'Rescale', enabled: true,
        match: { operator: 'exact', value: 'SCALE' },
        conversion: {
            type: 'continuous_to_continuous', inputMin: 0, inputMax: 1,
            outputStart: 0, outputEnd: 1e308, clamp: false, decimalPlaces: 2
        }
    }
    let settings = snapshot({ schemaVersion: 1, rules: [rule] })
    assert.equal(score(4, 'SCALE', settings).status, 'error')

    rule.conversion.clamp = 'false'
    assert.equal(scoreConversion.validateConfig({ schemaVersion: 1, rules: [rule] }).ok, false)

    rule.conversion = {
        type: 'continuous_to_continuous', inputMin: -1e308, inputMax: 1e308,
        outputStart: 0, outputEnd: 4, clamp: true, decimalPlaces: 2
    }
    assert.equal(scoreConversion.validateConfig({ schemaVersion: 1, rules: [rule] }).ok, false)
})

test('discrete numeric output is final and is not rounded again', () => {
    let settings = snapshot({
        schemaVersion: 1,
        rules: [{
            id: 'numeric', label: 'Numeric', enabled: true,
            match: { operator: 'exact', value: 'NUM' },
            conversion: {
                type: 'continuous_to_discrete_numeric',
                bands: [{ upperExclusive: 3, output: 1.5 }],
                otherwise: 3.5
            }
        }]
    })
    assert.equal(score(2, 'NUM', settings).value, '1.5 ! !ex')
    assert.equal(score(3, 'NUM', settings).value, '3.5 ! !ex')
})

test('discrete thresholds support exclusive and inclusive upper bounds', () => {
    let config = {
        schemaVersion: scoreConversion.CONFIG_SCHEMA_VERSION,
        rules: [{
            id: 'mixed-boundaries',
            label: 'Mixed boundaries',
            enabled: true,
            match: { operator: 'exact', value: 'MIXED' },
            conversion: {
                type: 'continuous_to_discrete_text',
                bands: [
                    { upperExclusive: 2, output: 'LOW' },
                    { upperInclusive: 3, output: 'MID' }
                ],
                otherwise: 'HIGH'
            }
        }]
    }
    let settings = snapshot(config)
    assert.equal(score(1.999, 'MIXED', settings).convertedValue, 'LOW')
    assert.equal(score(2, 'MIXED', settings).convertedValue, 'MID')
    assert.equal(score(3, 'MIXED', settings).convertedValue, 'MID')
    assert.equal(score(3.001, 'MIXED', settings).convertedValue, 'HIGH')

    let legacySettings = snapshot({
        schemaVersion: 1,
        rules: [{
            id: 'legacy-exclusive',
            label: 'Legacy exclusive',
            enabled: true,
            match: { operator: 'exact', value: 'LEGACY' },
            conversion: {
                type: 'continuous_to_discrete_text',
                bands: [{ upperExclusive: 2, output: 'LOW' }],
                otherwise: 'HIGH'
            }
        }]
    })
    assert.equal(score(2, 'LEGACY', legacySettings).convertedValue, 'HIGH')
    assert.deepEqual(legacySettings.config.rules[0].conversion.bands[0], { upperExclusive: 2, output: 'LOW' })
})

test('strict numeric parsing rejects coercive and non-finite values', () => {
    ;[null, true, false, [], {}, '1e2', 'NaN', Infinity, -Infinity].forEach((value) => {
        assert.equal(scoreConversion.parseFiniteNumber(value).ok, false)
    })
    ;[4, ' 4 ', '-0.5', '.75', '+2.'].forEach((value) => {
        assert.equal(scoreConversion.parseFiniteNumber(value).ok, true)
    })
})

test('Synergy missing-mark sentinel score compares as the Mi comment value', () => {
    assert.equal(scoreConversion.normalizeSynergyScoreEntryValue('0.49 Mi'), 'MI')
    assert.equal(scoreConversion.normalizeSynergyScoreEntryValue('.490 MI !ex'), 'MI')
    assert.equal(scoreConversion.normalizeSynergyScoreEntryValue('mi !ex'), 'MI')
    assert.equal(scoreConversion.normalizeSynergyScoreEntryValue('0.49 La'), '0.49 LA')
    assert.equal(scoreConversion.normalizeSynergyScoreEntryValue('0.5 Mi'), '0.5 MI')
})

test('Synergy Mi comparison requires the target standard to contain the sentinel score', () => {
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: '0.49', comment: 'Mi' }, 'mi !ex'),
        true
    )
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: '', comment: 'Mi' }, 'mi !ex'),
        false
    )
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: 'E', comment: 'La' }, 'E La !ex'),
        true
    )
})

test('Synergy comparison includes the assignment excused state', () => {
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: 'E', comment: '', excused: true }, 'E ! !ex'),
        false
    )
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: '', comment: '', excused: true }, '! ex'),
        true
    )
    assert.equal(
        scoreConversion.synergyScoreEntryMatches({ score: '', comment: '', excused: false }, '! ex'),
        false
    )
})

test('invalid configuration blocks snapshots while missing and empty config remain distinct', () => {
    let missing = scoreConversion.createSettingsSnapshot({}, { configPresent: false })
    assert.equal(missing.ok, true)
    assert.equal(missing.snapshot.config.rules.length, 1)

    let empty = scoreConversion.createSettingsSnapshot({ scoreConversionConfig: { schemaVersion: 1, rules: [] } })
    assert.equal(empty.ok, true)
    assert.equal(empty.snapshot.config.rules.length, 0)

    let newer = scoreConversion.createSettingsSnapshot({
        scoreConversionConfig: { schemaVersion: scoreConversion.CONFIG_SCHEMA_VERSION + 1, rules: [] }
    })
    assert.equal(newer.ok, false)

    let legacy = scoreConversion.createSettingsSnapshot({ scoreConversionConfig: { schemaVersion: 1, rules: [] } })
    assert.equal(legacy.ok, true)
    assert.equal(legacy.snapshot.config.schemaVersion, scoreConversion.CONFIG_SCHEMA_VERSION)

    let invalidEnabled = scoreConversion.getDefaultConfig()
    invalidEnabled.rules[0].enabled = 'false'
    assert.equal(scoreConversion.validateConfig(invalidEnabled).ok, false)
})

test('unsafe text and invalid thresholds are rejected', () => {
    let base = scoreConversion.getDefaultConfig()
    base.rules[0].conversion.bands[0].output = 'bad token'
    assert.equal(scoreConversion.validateConfig(base).ok, false)
    base = scoreConversion.getDefaultConfig()
    base.rules[0].conversion.bands[0].output = '!ex'
    assert.equal(scoreConversion.validateConfig(base).ok, false)
    base = scoreConversion.getDefaultConfig()
    base.rules[0].conversion.bands[1].upperInclusive = 1
    assert.equal(scoreConversion.validateConfig(base).ok, false)
    base = scoreConversion.getDefaultConfig()
    base.rules[0].conversion.bands[0].upperExclusive = 1
    assert.equal(scoreConversion.validateConfig(base).ok, false)
    base = scoreConversion.getDefaultConfig()
    delete base.rules[0].conversion.bands[0].upperInclusive
    assert.equal(scoreConversion.validateConfig(base).ok, false)
})

test('row preparation synthesizes missing records and reports ambiguous IDs', () => {
    let settings = snapshot(undefined, { missingPref: 'comment' })
    let submissions = [
        { synergy_id: '1', rubric_assessment: { target: { points: 4 } } },
        { synergy_id: '2', rubric_assessment: { other: { points: 3 } } },
        { synergy_id: '4', rubric_assessment: { target: { points: 2 } } },
        { synergy_id: '4', rubric_assessment: { target: { points: 3 } } },
        { synergy_id: 'outside', rubric_assessment: { target: { points: 4 } } },
        { synergy_id: '', rubric_assessment: { target: { points: 4 } } }
    ]
    let prepared = scoreConversion.preparePasteRows({
        visibleSynergyIds: ['1', '2', '3', '4'],
        submissions,
        rubricId: 'target',
        outcomeName: 'SEC.SFS.TEST',
        snapshot: settings
    })
    assert.equal(prepared.ok, true)
    assert.deepEqual(prepared.rows.map((row) => row.result.status), ['paste', 'paste', 'paste', 'error'])
    assert.equal(prepared.rows[0].result.value, 'I ! !ex')
    assert.equal(prepared.rows[1].result.value, 'mi !ex')
    assert.equal(prepared.rows[2].result.value, 'mi !ex')
    assert.equal(prepared.summary.synthesized, 2)
    assert.equal(prepared.summary.duplicateSubmissionIds, 1)
    assert.equal(prepared.summary.outOfScopeSubmissions, 1)
    assert.equal(prepared.summary.blankSubmissionIds, 1)
})

test('duplicate and blank visible IDs are diagnosed', () => {
    let prepared = scoreConversion.preparePasteRows({
        visibleSynergyIds: ['', '1', '1'],
        submissions: [{ synergy_id: '1', rubric_assessment: { target: { points: 4 } } }],
        rubricId: 'target',
        outcomeName: 'SEC.SFS',
        snapshot: snapshot()
    })
    assert.equal(prepared.summary.blankVisibleIds, 1)
    assert.equal(prepared.summary.duplicateVisibleIds, 1)
    assert.equal(prepared.rows[0].result.status, 'error')
})

test('unsupported snapshots block row preparation before any row can paste', () => {
    let prepared = scoreConversion.preparePasteRows({
        visibleSynergyIds: ['1'],
        submissions: [{ synergy_id: '1', rubric_assessment: { target: { points: 4 } } }],
        rubricId: 'target',
        outcomeName: 'SEC.SFS',
        snapshot: { schemaVersion: 99, config: scoreConversion.getDefaultConfig() }
    })
    assert.equal(prepared.ok, false)
    assert.deepEqual(prepared.rows, [])
})

test('operation snapshots retain conversion behavior through message-style serialization', () => {
    let original = snapshot()
    let received = JSON.parse(JSON.stringify(original))
    assert.deepEqual(received, original)
    assert.equal(scoreConversion.formatScoreRecord({ score: 3.5 }, 'SEC.SFS.TEST', received).value, 'I ! !ex')
})

test('configuration size guard protects sync storage', () => {
    let rules = []
    for (let i = 0; i < scoreConversion.MAX_RULES; i++) {
        rules.push({
            id: `large-${i}`,
            label: `Rule ${i} ${'x'.repeat(80)}`,
            enabled: true,
            match: { operator: 'contains', value: `TARGET-${i}-${'y'.repeat(160)}` },
            conversion: {
                type: 'continuous_to_discrete_text',
                bands: Array.from({ length: scoreConversion.MAX_BANDS }, (_, band) => ({
                    upperExclusive: band,
                    output: `V${band}`
                })),
                otherwise: 'FINAL'
            }
        })
    }
    let result = scoreConversion.validateConfig({ schemaVersion: 1, rules })
    assert.equal(result.ok, false)
    assert.match(result.error, /byte|storage|exceeds/i)
})

;(function initializeBsdScoreConversion(root) {
    if (root.BsdScoreConversion) {
        if (typeof module === 'object' && module.exports) {
            module.exports = root.BsdScoreConversion
        }
        return
    }

    const STORAGE_KEY = 'scoreConversionConfig'
    const CONFIG_SCHEMA_VERSION = 2
    const LEGACY_CONFIG_SCHEMA_VERSION = 1
    const SETTINGS_SCHEMA_VERSION = 1
    const MAX_RULES = 25
    const MAX_BANDS = 20
    const MAX_CONFIG_BYTES = 7500
    const MATCH_OPERATORS = ['starts_with', 'contains', 'ends_with', 'exact']
    const CONVERSION_TYPES = [
        'continuous_to_continuous',
        'continuous_to_discrete_numeric',
        'continuous_to_discrete_text'
    ]

    const DEFAULT_CONFIG = {
        schemaVersion: CONFIG_SCHEMA_VERSION,
        rules: [
            {
                id: 'bsd-sec-sfs-default',
                label: 'BSD Skills for Success Grading Conversions',
                enabled: true,
                match: {
                    operator: 'starts_with',
                    value: 'SEC.SFS'
                },
                conversion: {
                    type: 'continuous_to_discrete_text',
                    bands: [
                        { upperInclusive: 1, output: 'E' },
                        { upperInclusive: 2, output: 'G' },
                        { upperInclusive: 3, output: 'P' },
                        { upperInclusive: 4, output: 'I' }
                    ],
                    otherwise: 'I'
                }
            }
        ]
    }

    function isPlainObject(value) {
        return Boolean(value && typeof value === 'object' && !Array.isArray(value))
    }

    function clone(value) {
        return JSON.parse(JSON.stringify(value))
    }

    function errorResult(message) {
        return { ok: false, error: String(message || 'Invalid score conversion configuration.') }
    }

    function byteLength(value) {
        let json = typeof value === 'string' ? value : JSON.stringify(value)
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(json).length
        }
        return unescape(encodeURIComponent(json)).length
    }

    function parseFiniteNumber(value) {
        if (typeof value === 'number') {
            return Number.isFinite(value)
                ? { ok: true, value: value }
                : errorResult('Value must be a finite number.')
        }
        if (typeof value !== 'string') {
            return errorResult('Value must be a number or decimal string.')
        }
        let trimmed = value.trim()
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
            return errorResult('Value must use conventional decimal notation.')
        }
        let parsed = Number(trimmed)
        return Number.isFinite(parsed)
            ? { ok: true, value: parsed }
            : errorResult('Value must be a finite number.')
    }

    function normalizeSynergyScoreEntryValue(value) {
        let tokens = String(value == null ? '' : value)
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase()
            .split(' ')
            .filter(Boolean)
            .filter((token) => token !== '!' && token !== '!EX')

        // Synergy stores its Mi comment-code assignment value as a 0.49 score.
        // That pair is one logical missing value, not a numeric score plus comment.
        if (tokens.length === 2 && tokens.includes('MI')) {
            let scoreToken = tokens.find((token) => token !== 'MI')
            let parsedScore = parseFiniteNumber(scoreToken)
            if (parsedScore.ok && Math.abs(parsedScore.value - 0.49) < 1e-9) {
                return 'MI'
            }
        }

        return tokens.join(' ')
    }

    function isMiSentinelScore(value) {
        let parsedScore = parseFiniteNumber(String(value == null ? '' : value).trim())
        return parsedScore.ok && Math.abs(parsedScore.value - 0.49) < 1e-9
    }

    function synergyScoreEntryMatches(currentEntry, intendedValue) {
        let structuredEntry = isPlainObject(currentEntry)
        let currentScore = structuredEntry ? currentEntry.score : currentEntry
        let currentComment = structuredEntry ? currentEntry.comment : ''
        let currentExcused = structuredEntry && Boolean(currentEntry.excused)
        let currentValue = structuredEntry
            ? [currentScore, currentComment, currentExcused ? 'ex' : '']
                .filter((value) => String(value == null ? '' : value).trim())
                .join(' ')
            : currentEntry
        let currentNormalized = normalizeSynergyScoreEntryValue(currentValue)
        let intendedNormalized = normalizeSynergyScoreEntryValue(intendedValue)

        // Cmt is shared by every standard under an assignment. A shared Mi alone
        // does not mean this particular standard has Synergy's stored Mi score.
        if (structuredEntry && intendedNormalized === 'MI' && !isMiSentinelScore(currentScore)) {
            return false
        }

        return currentNormalized === intendedNormalized
    }

    function normalizeRoundUpFrom(value, fallback = 0.5) {
        let parsed = Number(value)
        if (!Number.isFinite(parsed)) {
            parsed = Number(fallback)
        }
        if (!Number.isFinite(parsed)) {
            parsed = 0.5
        }
        parsed = Math.max(0.01, Math.min(0.99, parsed))
        return Math.round(parsed * 100) / 100
    }

    function normalizeMissingPref(value, fallback = 'skip') {
        let normalized = String(value || fallback || 'skip')
        return ['skip', 'comment'].includes(normalized) ? normalized : 'skip'
    }

    function normalizeTextOutput(value, path) {
        if (typeof value !== 'string') {
            return errorResult(`${path} must be text.`)
        }
        let output = value.trim()
        if (!output) {
            return errorResult(`${path} cannot be blank.`)
        }
        if (output.length > 12) {
            return errorResult(`${path} must be 12 characters or fewer.`)
        }
        if (/\s|[\u0000-\u001f\u007f]/u.test(output) || output.includes('!')) {
            return errorResult(`${path} must be one visible token without spaces or !.`)
        }
        if (['mi', 'la', 'ex', '!ex'].includes(output.toLowerCase())) {
            return errorResult(`${path} conflicts with a reserved Synergy command.`)
        }
        return { ok: true, value: output }
    }

    function normalizeDiscreteConversion(conversion, outputType, path) {
        if (!Array.isArray(conversion.bands) || conversion.bands.length === 0) {
            return errorResult(`${path}.bands must contain at least one threshold.`)
        }
        if (conversion.bands.length > MAX_BANDS) {
            return errorResult(`${path}.bands cannot contain more than ${MAX_BANDS} thresholds.`)
        }

        let bands = []
        let previousBound = Number.NEGATIVE_INFINITY
        for (let i = 0; i < conversion.bands.length; i++) {
            let band = conversion.bands[i]
            if (!isPlainObject(band)) {
                return errorResult(`${path}.bands[${i}] must be an object.`)
            }
            let hasExclusive = Object.prototype.hasOwnProperty.call(band, 'upperExclusive')
            let hasInclusive = Object.prototype.hasOwnProperty.call(band, 'upperInclusive')
            if (hasExclusive === hasInclusive) {
                return errorResult(`${path}.bands[${i}] must contain exactly one of upperExclusive or upperInclusive.`)
            }
            let boundaryKey = hasInclusive ? 'upperInclusive' : 'upperExclusive'
            let bound = parseFiniteNumber(band[boundaryKey])
            if (!bound.ok) {
                return errorResult(`${path}.bands[${i}].${boundaryKey} is invalid.`)
            }
            if (bound.value <= previousBound) {
                return errorResult(`${path}.bands thresholds must be strictly increasing.`)
            }
            previousBound = bound.value

            let output = outputType === 'text'
                ? normalizeTextOutput(band.output, `${path}.bands[${i}].output`)
                : parseFiniteNumber(band.output)
            if (!output.ok) {
                return errorResult(output.error || `${path}.bands[${i}].output is invalid.`)
            }
            bands.push({ [boundaryKey]: bound.value, output: output.value })
        }

        let otherwise = outputType === 'text'
            ? normalizeTextOutput(conversion.otherwise, `${path}.otherwise`)
            : parseFiniteNumber(conversion.otherwise)
        if (!otherwise.ok) {
            return errorResult(otherwise.error || `${path}.otherwise is invalid.`)
        }

        return {
            ok: true,
            value: {
                type: outputType === 'text'
                    ? 'continuous_to_discrete_text'
                    : 'continuous_to_discrete_numeric',
                bands: bands,
                otherwise: otherwise.value
            }
        }
    }

    function normalizeConversion(conversion, path) {
        if (!isPlainObject(conversion) || !CONVERSION_TYPES.includes(conversion.type)) {
            return errorResult(`${path}.type is not supported.`)
        }
        if (conversion.type === 'continuous_to_discrete_text') {
            return normalizeDiscreteConversion(conversion, 'text', path)
        }
        if (conversion.type === 'continuous_to_discrete_numeric') {
            return normalizeDiscreteConversion(conversion, 'number', path)
        }

        let inputMin = parseFiniteNumber(conversion.inputMin)
        let inputMax = parseFiniteNumber(conversion.inputMax)
        let outputStart = parseFiniteNumber(conversion.outputStart)
        let outputEnd = parseFiniteNumber(conversion.outputEnd)
        if (!inputMin.ok || !inputMax.ok || !outputStart.ok || !outputEnd.ok) {
            return errorResult(`${path} rescale endpoints must all be finite numbers.`)
        }
        if (inputMin.value >= inputMax.value) {
            return errorResult(`${path}.inputMin must be less than inputMax.`)
        }
        if (outputStart.value === outputEnd.value) {
            return errorResult(`${path} output endpoints must differ.`)
        }
        if (
            !Number.isFinite(inputMax.value - inputMin.value) ||
            !Number.isFinite(outputEnd.value - outputStart.value)
        ) {
            return errorResult(`${path} rescale ranges are too large.`)
        }
        if (conversion.clamp != null && typeof conversion.clamp !== 'boolean') {
            return errorResult(`${path}.clamp must be true or false.`)
        }
        let decimalPlaces = Number(conversion.decimalPlaces == null ? 2 : conversion.decimalPlaces)
        if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
            return errorResult(`${path}.decimalPlaces must be an integer from 0 through 6.`)
        }
        return {
            ok: true,
            value: {
                type: 'continuous_to_continuous',
                inputMin: inputMin.value,
                inputMax: inputMax.value,
                outputStart: outputStart.value,
                outputEnd: outputEnd.value,
                clamp: conversion.clamp !== false,
                decimalPlaces: decimalPlaces
            }
        }
    }

    function validateConfig(rawConfig) {
        if (!isPlainObject(rawConfig)) {
            return errorResult('Score conversion configuration must be an object.')
        }
        if (![LEGACY_CONFIG_SCHEMA_VERSION, CONFIG_SCHEMA_VERSION].includes(rawConfig.schemaVersion)) {
            return errorResult(`Unsupported score conversion schema version: ${String(rawConfig.schemaVersion)}.`)
        }
        if (!Array.isArray(rawConfig.rules)) {
            return errorResult('Score conversion rules must be an array.')
        }
        if (rawConfig.rules.length > MAX_RULES) {
            return errorResult(`Score conversion configuration cannot contain more than ${MAX_RULES} rules.`)
        }

        let normalizedRules = []
        let ids = new Set()
        for (let i = 0; i < rawConfig.rules.length; i++) {
            let rule = rawConfig.rules[i]
            let path = `rules[${i}]`
            if (!isPlainObject(rule)) {
                return errorResult(`${path} must be an object.`)
            }
            let id = String(rule.id || '').trim()
            let label = String(rule.label || '').trim()
            if (!id || id.length > 64 || !/^[A-Za-z0-9._-]+$/.test(id)) {
                return errorResult(`${path}.id must be 1-64 letters, numbers, dots, underscores, or hyphens.`)
            }
            if (ids.has(id)) {
                return errorResult(`Rule id ${id} is duplicated.`)
            }
            ids.add(id)
            if (!label || label.length > 100) {
                return errorResult(`${path}.label must be 1-100 characters.`)
            }
            if (typeof rule.enabled !== 'boolean') {
                return errorResult(`${path}.enabled must be true or false.`)
            }
            if (!isPlainObject(rule.match) || !MATCH_OPERATORS.includes(rule.match.operator)) {
                return errorResult(`${path}.match.operator is not supported.`)
            }
            let matchValue = typeof rule.match.value === 'string' ? rule.match.value.trim() : ''
            if (!matchValue || matchValue.length > 200) {
                return errorResult(`${path}.match.value must be 1-200 characters.`)
            }
            let conversion = normalizeConversion(rule.conversion, `${path}.conversion`)
            if (!conversion.ok) {
                return conversion
            }
            normalizedRules.push({
                id: id,
                label: label,
                enabled: rule.enabled,
                match: {
                    operator: rule.match.operator,
                    value: matchValue
                },
                conversion: conversion.value
            })
        }

        let config = { schemaVersion: CONFIG_SCHEMA_VERSION, rules: normalizedRules }
        if (byteLength(config) > MAX_CONFIG_BYTES) {
            return errorResult(`Score conversion configuration exceeds the ${MAX_CONFIG_BYTES}-byte sync-storage safety limit.`)
        }
        return { ok: true, config: config }
    }

    function getDefaultConfig() {
        return clone(DEFAULT_CONFIG)
    }

    function createSettingsSnapshot(rawSettings, options = {}) {
        let raw = isPlainObject(rawSettings) ? rawSettings : {}
        let configPresent = Object.prototype.hasOwnProperty.call(options, 'configPresent')
            ? Boolean(options.configPresent)
            : Object.prototype.hasOwnProperty.call(raw, STORAGE_KEY)
        let rawConfig = configPresent ? raw[STORAGE_KEY] : getDefaultConfig()
        let configResult = validateConfig(rawConfig)
        if (!configResult.ok) {
            return errorResult(configResult.error)
        }
        let snapshot = {
            schemaVersion: SETTINGS_SCHEMA_VERSION,
            roundUpFrom: normalizeRoundUpFrom(raw.roundUpFrom, 0.5),
            missingPref: normalizeMissingPref(raw.missingPref, 'skip'),
            config: configResult.config
        }
        return {
            ok: true,
            snapshot: snapshot,
            fingerprint: JSON.stringify(snapshot),
            configSource: configPresent ? 'stored' : 'default'
        }
    }

    function validateSettingsSnapshot(rawSnapshot) {
        if (!isPlainObject(rawSnapshot) || rawSnapshot.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
            return errorResult('Unsupported or missing score settings snapshot.')
        }
        let configResult = validateConfig(rawSnapshot.config)
        if (!configResult.ok) {
            return configResult
        }
        let snapshot = {
            schemaVersion: SETTINGS_SCHEMA_VERSION,
            roundUpFrom: normalizeRoundUpFrom(rawSnapshot.roundUpFrom, 0.5),
            missingPref: normalizeMissingPref(rawSnapshot.missingPref, 'skip'),
            config: configResult.config
        }
        return { ok: true, snapshot: snapshot, fingerprint: JSON.stringify(snapshot) }
    }

    function normalizeOutcomeName(value) {
        return String(value == null ? '' : value).trim()
    }

    function ruleMatchesOutcome(rule, outcomeName) {
        if (!rule || rule.enabled === false || !rule.match) {
            return false
        }
        let outcome = normalizeOutcomeName(outcomeName).toLowerCase()
        let wanted = normalizeOutcomeName(rule.match.value).toLowerCase()
        if (!outcome || !wanted) {
            return false
        }
        switch (rule.match.operator) {
            case 'starts_with': return outcome.startsWith(wanted)
            case 'contains': return outcome.includes(wanted)
            case 'ends_with': return outcome.endsWith(wanted)
            case 'exact': return outcome === wanted
            default: return false
        }
    }

    function findMatchingRule(outcomeName, config) {
        let rules = config && Array.isArray(config.rules) ? config.rules : []
        return rules.find((rule) => ruleMatchesOutcome(rule, outcomeName)) || null
    }

    function roundLegacyScore(score, roundUpFrom) {
        let fraction = score - Math.floor(score)
        return fraction < normalizeRoundUpFrom(roundUpFrom, 0.5)
            ? Math.floor(score)
            : Math.round(score)
    }

    function normalizeRoundedNumber(value, decimalPlaces) {
        let normalized = Number(Number(value).toFixed(decimalPlaces))
        return Object.is(normalized, -0) ? 0 : normalized
    }

    function convertWithRule(input, rule) {
        let conversion = rule.conversion
        if (conversion.type === 'continuous_to_continuous') {
            let working = input
            if (conversion.clamp) {
                working = Math.max(conversion.inputMin, Math.min(conversion.inputMax, working))
            }
            let ratio = (working - conversion.inputMin) / (conversion.inputMax - conversion.inputMin)
            let output = conversion.outputStart + ratio * (conversion.outputEnd - conversion.outputStart)
            return normalizeRoundedNumber(output, conversion.decimalPlaces)
        }
        for (let i = 0; i < conversion.bands.length; i++) {
            let band = conversion.bands[i]
            let hasInclusiveBound = Object.prototype.hasOwnProperty.call(band, 'upperInclusive')
            let upperBound = hasInclusiveBound ? band.upperInclusive : band.upperExclusive
            if (hasInclusiveBound ? input <= upperBound : input < upperBound) {
                return band.output
            }
        }
        return conversion.otherwise
    }

    function getMissingResult(missingPref, reason) {
        switch (normalizeMissingPref(missingPref, 'skip')) {
            case 'comment':
                return { status: 'paste', value: 'mi !ex', reason: reason, source: 'missing' }
            case 'skip':
            default:
                return { status: 'skip', reason: reason || 'Missing score is configured to skip.' }
        }
    }

    function isBlankScore(value) {
        return value == null || (typeof value === 'string' && value.trim() === '')
    }

    function formatScoreRecord(scoreRecord, outcomeName, rawSnapshot) {
        let snapshotResult = validateSettingsSnapshot(rawSnapshot)
        if (!snapshotResult.ok) {
            return { status: 'error', reason: snapshotResult.error }
        }
        let snapshot = snapshotResult.snapshot
        let record = isPlainObject(scoreRecord) ? scoreRecord : {}

        if (record.excused) {
            return { status: 'paste', value: '! ex', source: 'excused', rule: null }
        }
        if (record.missing || isBlankScore(record.score)) {
            return getMissingResult(snapshot.missingPref, record.missingReason || 'Canvas score is missing.')
        }

        let parsed = parseFiniteNumber(record.score)
        if (!parsed.ok) {
            return { status: 'error', reason: `Invalid Canvas score: ${parsed.error}` }
        }

        let rule = findMatchingRule(outcomeName, snapshot.config)
        let finalValue
        let source
        if (rule) {
            finalValue = convertWithRule(parsed.value, rule)
            source = 'configured'
            if (typeof finalValue === 'number' && !Number.isFinite(finalValue)) {
                return { status: 'error', reason: 'Configured score conversion produced a non-finite value.' }
            }
        } else {
            finalValue = roundLegacyScore(parsed.value, snapshot.roundUpFrom)
            source = 'legacy_rounding'
            if (finalValue === 0) {
                return getMissingResult(snapshot.missingPref, 'Unmatched score rounded to zero.')
            }
        }

        let token = String(finalValue)
        let value = record.late ? `${token} la !ex` : `${token} ! !ex`
        return {
            status: 'paste',
            value: value,
            rawValue: parsed.value,
            convertedValue: finalValue,
            source: source,
            rule: rule ? {
                id: rule.id,
                label: rule.label,
                conversionType: rule.conversion.type
            } : null
        }
    }

    function preparePasteRows(args) {
        let options = isPlainObject(args) ? args : {}
        let snapshotResult = validateSettingsSnapshot(options.snapshot)
        if (!snapshotResult.ok) {
            return { ok: false, error: snapshotResult.error, rows: [], summary: null }
        }

        let rubricId = String(options.rubricId == null ? '' : options.rubricId)
        let submissions = Array.isArray(options.submissions) ? options.submissions : []
        let rawVisibleIds = Array.isArray(options.visibleSynergyIds) ? options.visibleSynergyIds : []
        let visibleCounts = Object.create(null)
        let visibleOrder = []
        let blankVisibleIds = 0
        rawVisibleIds.forEach((rawId) => {
            let id = String(rawId == null ? '' : rawId).trim()
            if (!id) {
                blankVisibleIds += 1
                return
            }
            if (!visibleCounts[id]) {
                visibleCounts[id] = 0
                visibleOrder.push(id)
            }
            visibleCounts[id] += 1
        })

        let submissionsById = Object.create(null)
        let blankSubmissionIds = 0
        submissions.forEach((submission) => {
            let id = String(submission && submission.synergy_id != null ? submission.synergy_id : '').trim()
            if (!id) {
                blankSubmissionIds += 1
                return
            }
            if (!submissionsById[id]) {
                submissionsById[id] = []
            }
            submissionsById[id].push(submission)
        })

        let visibleSet = new Set(visibleOrder)
        let outOfScopeSubmissions = Object.keys(submissionsById).reduce((count, id) => {
            return count + (visibleSet.has(id) ? 0 : submissionsById[id].length)
        }, 0)

        let rows = []
        visibleOrder.forEach((id) => {
            let matches = submissionsById[id] || []
            if (visibleCounts[id] > 1) {
                rows.push({
                    synergyId: id,
                    submission: matches[0] || null,
                    synthesized: false,
                    result: { status: 'error', reason: 'Duplicate visible Synergy student ID.' }
                })
                return
            }
            if (matches.length > 1) {
                rows.push({
                    synergyId: id,
                    submission: matches[0],
                    synthesized: false,
                    result: { status: 'error', reason: 'Multiple Canvas submissions map to this Synergy student ID.' }
                })
                return
            }

            let submission = matches[0] || null
            let synthesized = false
            let scoreRecord
            if (!submission) {
                synthesized = true
                scoreRecord = {
                    score: '',
                    excused: false,
                    late: false,
                    missing: true,
                    missingReason: 'No Canvas submission matched this visible Synergy student.'
                }
            } else {
                let assessment = isPlainObject(submission.rubric_assessment)
                    ? submission.rubric_assessment
                    : null
                let hasCriterion = Boolean(
                    assessment && Object.prototype.hasOwnProperty.call(assessment, rubricId)
                )
                if (!hasCriterion) {
                    synthesized = true
                    scoreRecord = {
                        score: '',
                        excused: Boolean(submission.excused),
                        late: Boolean(submission.late),
                        missing: true,
                        missingReason: 'Canvas submission has no score for the selected criterion.'
                    }
                } else {
                    let criterion = assessment[rubricId]
                    let points = isPlainObject(criterion) && Object.prototype.hasOwnProperty.call(criterion, 'points')
                        ? criterion.points
                        : ''
                    scoreRecord = {
                        score: points,
                        excused: Boolean(submission.excused),
                        late: Boolean(submission.late),
                        missing: Boolean(submission.missing || isBlankScore(points)),
                        missingReason: submission.missing
                            ? 'Canvas marked this submission missing.'
                            : 'Canvas criterion score is blank.'
                    }
                }
            }

            rows.push({
                synergyId: id,
                submission: submission,
                synthesized: synthesized,
                scoreRecord: scoreRecord,
                result: formatScoreRecord(scoreRecord, options.outcomeName, snapshotResult.snapshot)
            })
        })

        let summary = {
            visibleStudents: visibleOrder.length,
            paste: rows.filter((row) => row.result.status === 'paste').length,
            skip: rows.filter((row) => row.result.status === 'skip').length,
            error: rows.filter((row) => row.result.status === 'error').length,
            synthesized: rows.filter((row) => row.synthesized).length,
            blankVisibleIds: blankVisibleIds,
            blankSubmissionIds: blankSubmissionIds,
            duplicateVisibleIds: Object.keys(visibleCounts).filter((id) => visibleCounts[id] > 1).length,
            duplicateSubmissionIds: Object.keys(submissionsById).filter((id) => submissionsById[id].length > 1).length,
            outOfScopeSubmissions: outOfScopeSubmissions
        }
        return { ok: true, rows: rows, summary: summary, snapshot: snapshotResult.snapshot }
    }

    function getShadowWarnings(config) {
        let result = validateConfig(config)
        if (!result.ok) {
            return []
        }
        let enabled = result.config.rules.filter((rule) => rule.enabled)
        let warnings = []
        for (let laterIndex = 1; laterIndex < enabled.length; laterIndex++) {
            let later = enabled[laterIndex]
            let laterValue = later.match.value.toLowerCase()
            for (let earlierIndex = 0; earlierIndex < laterIndex; earlierIndex++) {
                let earlier = enabled[earlierIndex]
                let earlierValue = earlier.match.value.toLowerCase()
                let shadowed = false
                if (earlier.match.operator === 'exact') {
                    shadowed = later.match.operator === 'exact' && laterValue === earlierValue
                } else if (earlier.match.operator === 'starts_with') {
                    shadowed = ['starts_with', 'exact'].includes(later.match.operator) && laterValue.startsWith(earlierValue)
                } else if (earlier.match.operator === 'ends_with') {
                    shadowed = ['ends_with', 'exact'].includes(later.match.operator) && laterValue.endsWith(earlierValue)
                } else if (earlier.match.operator === 'contains') {
                    shadowed = laterValue.includes(earlierValue)
                }
                if (shadowed) {
                    warnings.push(`“${later.label}” may be shadowed by earlier rule “${earlier.label}”.`)
                    break
                }
            }
        }
        return warnings
    }

    const api = {
        STORAGE_KEY: STORAGE_KEY,
        CONFIG_SCHEMA_VERSION: CONFIG_SCHEMA_VERSION,
        SETTINGS_SCHEMA_VERSION: SETTINGS_SCHEMA_VERSION,
        MAX_RULES: MAX_RULES,
        MAX_BANDS: MAX_BANDS,
        MAX_CONFIG_BYTES: MAX_CONFIG_BYTES,
        MATCH_OPERATORS: MATCH_OPERATORS.slice(),
        CONVERSION_TYPES: CONVERSION_TYPES.slice(),
        getDefaultConfig: getDefaultConfig,
        validateConfig: validateConfig,
        createSettingsSnapshot: createSettingsSnapshot,
        validateSettingsSnapshot: validateSettingsSnapshot,
        normalizeRoundUpFrom: normalizeRoundUpFrom,
        normalizeMissingPref: normalizeMissingPref,
        parseFiniteNumber: parseFiniteNumber,
        normalizeSynergyScoreEntryValue: normalizeSynergyScoreEntryValue,
        isMiSentinelScore: isMiSentinelScore,
        synergyScoreEntryMatches: synergyScoreEntryMatches,
        normalizeOutcomeName: normalizeOutcomeName,
        ruleMatchesOutcome: ruleMatchesOutcome,
        findMatchingRule: findMatchingRule,
        roundLegacyScore: roundLegacyScore,
        formatScoreRecord: formatScoreRecord,
        preparePasteRows: preparePasteRows,
        getShadowWarnings: getShadowWarnings,
        byteLength: byteLength
    }

    root.BsdScoreConversion = api
    if (typeof module === 'object' && module.exports) {
        module.exports = api
    }
})(typeof globalThis !== 'undefined' ? globalThis : this)

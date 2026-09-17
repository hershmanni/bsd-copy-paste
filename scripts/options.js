let draftConfig = BsdScoreConversion.getDefaultConfig()
let loadedConfigError = ''
const autosaveDelayMs = 300
let autosaveTimer = null
let autosaveRevision = 0
let pendingAutosave = null
let autosaveDrainPromise = null
let optionsRestored = false

function cloneValue(value) {
    return JSON.parse(JSON.stringify(value))
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;')
}

function uniqueRuleId() {
    let suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`
    return `rule-${suffix}`
}

function defaultConversion(type) {
    if (type === 'continuous_to_continuous') {
        return {
            type: type,
            inputMin: 0,
            inputMax: 4,
            outputStart: 0,
            outputEnd: 4,
            clamp: true,
            decimalPlaces: 2
        }
    }
    return {
        type: type,
        bands: [{ upperExclusive: 2, output: type === 'continuous_to_discrete_text' ? 'L' : 1 }],
        otherwise: type === 'continuous_to_discrete_text' ? 'H' : 2
    }
}

function getDiscreteBandBoundary(band) {
    let source = band && typeof band === 'object' ? band : {}
    if (Object.prototype.hasOwnProperty.call(source, 'upperInclusive')) {
        return { comparison: 'inclusive', value: source.upperInclusive }
    }
    return { comparison: 'exclusive', value: source.upperExclusive }
}

function defaultRule() {
    return {
        id: uniqueRuleId(),
        label: 'New score conversion',
        enabled: true,
        match: { operator: 'starts_with', value: '' },
        conversion: defaultConversion('continuous_to_discrete_text')
    }
}

function updateExplanation(value) {
    let normalized = BsdScoreConversion.normalizeRoundUpFrom(value, 0.5)
    let example = Math.round((2 + normalized) * 100) / 100
    let below = Math.round((2 + normalized - 0.01) * 100) / 100
    $('#explanation').text(`With this fallback, ${below} rounds to 2 and ${example} rounds to 3.`)
}

function setStatus(message, kind = '') {
    $('#status')
        .removeClass('error success')
        .addClass(kind)
        .text(String(message || ''))
}

function getAutosavePayload(showValidationErrors = true) {
    if (loadedConfigError) {
        return {
            ok: false,
            error: 'Settings were not saved. Reset to BSD defaults or finish a valid replacement rule first.'
        }
    }

    let rawRounding = String($('#amount').val() == null ? '' : $('#amount').val()).trim()
    let parsedRounding = BsdScoreConversion.parseFiniteNumber(rawRounding)
    if (!parsedRounding.ok || parsedRounding.value < 0.01 || parsedRounding.value > 0.99) {
        return {
            ok: false,
            error: 'Settings were not saved: the rounding threshold must be between 0.01 and 0.99.'
        }
    }

    let validation = validateDraft(showValidationErrors)
    if (!validation.ok) {
        return { ok: false, error: `Settings were not saved: ${validation.error}` }
    }

    let fallback = currentFallbackValues()
    return {
        ok: true,
        config: cloneValue(validation.config),
        payload: {
            roundUpFrom: fallback.roundUpFrom,
            missingPref: fallback.missingPref,
            [BsdScoreConversion.STORAGE_KEY]: validation.config
        }
    }
}

async function drainAutosaveQueue() {
    try {
        while (pendingAutosave) {
            let { saveRequest, revision } = pendingAutosave
            pendingAutosave = null
            try {
                await chrome.storage.sync.set(saveRequest.payload)
                if (revision !== autosaveRevision) {
                    continue
                }
                draftConfig = cloneValue(saveRequest.config)
                setStatus('Settings saved automatically.', 'success')
            } catch (error) {
                if (revision !== autosaveRevision) {
                    continue
                }
                setStatus(`Settings were not saved: ${error && error.message ? error.message : String(error)}`, 'error')
            }
        }
    } finally {
        autosaveDrainPromise = null
    }
}

function enqueueAutosave(saveRequest, revision) {
    pendingAutosave = { saveRequest: saveRequest, revision: revision }
    if (!autosaveDrainPromise) {
        autosaveDrainPromise = drainAutosaveQueue()
    }
    return autosaveDrainPromise
}

function scheduleAutosave(immediate = false) {
    if (!optionsRestored) {
        return Promise.resolve(false)
    }

    autosaveRevision += 1
    let revision = autosaveRevision
    if (autosaveTimer) {
        window.clearTimeout(autosaveTimer)
        autosaveTimer = null
    }

    let saveRequest = getAutosavePayload(immediate)
    if (!saveRequest.ok) {
        if (immediate) {
            setStatus(saveRequest.error, 'error')
        } else {
            setStatus('Finish this change to save it.')
        }
        return Promise.resolve(false)
    }

    setStatus('Saving settings…')
    if (immediate) {
        return enqueueAutosave(saveRequest, revision)
    }

    autosaveTimer = window.setTimeout(() => {
        autosaveTimer = null
        enqueueAutosave(saveRequest, revision)
    }, autosaveDelayMs)
    return Promise.resolve(true)
}

function matcherOptions(selected) {
    let options = [
        ['starts_with', 'Starts with'],
        ['contains', 'Contains'],
        ['ends_with', 'Ends with'],
        ['exact', 'Exact match']
    ]
    return options.map(([value, label]) => (
        `<option value="${value}"${selected === value ? ' selected' : ''}>${label}</option>`
    )).join('')
}

function conversionOptions(selected) {
    let options = [
        ['continuous_to_continuous', 'Continuous to continuous (rescale)'],
        ['continuous_to_discrete_numeric', 'Continuous to discrete numeric'],
        ['continuous_to_discrete_text', 'Continuous to discrete text']
    ]
    return options.map(([value, label]) => (
        `<option value="${value}"${selected === value ? ' selected' : ''}>${label}</option>`
    )).join('')
}

function renderRescaleEditor(conversion) {
    return `
        <div class="rescale-grid">
            <div class="rule-field"><label>Canvas minimum</label><input class="rescale-input-min" aria-label="Canvas minimum" type="number" step="any" value="${escapeHtml(conversion.inputMin)}"></div>
            <div class="rule-field"><label>Canvas maximum</label><input class="rescale-input-max" aria-label="Canvas maximum" type="number" step="any" value="${escapeHtml(conversion.inputMax)}"></div>
            <div class="rule-field"><label>Synergy start</label><input class="rescale-output-start" aria-label="Synergy start" type="number" step="any" value="${escapeHtml(conversion.outputStart)}"></div>
            <div class="rule-field"><label>Synergy end</label><input class="rescale-output-end" aria-label="Synergy end" type="number" step="any" value="${escapeHtml(conversion.outputEnd)}"></div>
            <div class="rule-field"><label>Decimal places (0-6)</label><input class="rescale-decimals" aria-label="Decimal places" type="number" min="0" max="6" step="1" value="${escapeHtml(conversion.decimalPlaces)}"></div>
            <div class="rule-field"><label><input class="rescale-clamp" type="checkbox"${conversion.clamp !== false ? ' checked' : ''}> Clamp scores to the Canvas input range</label></div>
        </div>
        <p class="options-help">When clamp is off, scores outside the Canvas range are extrapolated linearly.</p>
    `
}

function renderDiscreteEditor(conversion) {
    let isText = conversion.type === 'continuous_to_discrete_text'
    let outputType = isText ? 'text' : 'number'
    let bands = Array.isArray(conversion.bands) ? conversion.bands : []
    let bandHtml = bands.map((band, bandIndex) => {
        let boundary = getDiscreteBandBoundary(band)
        return `
            <div class="band-row" data-band-index="${bandIndex}">
                <button type="button" class="band-drag-handle" aria-label="Reorder threshold; drag or use Up and Down arrow keys" title="Drag to reorder, or use the Up and Down arrow keys"><span aria-hidden="true">⋮⋮</span></button>
                <span class="band-description">Canvas score</span>
                <select class="band-comparison" aria-label="Threshold comparison">
                    <option value="exclusive"${boundary.comparison === 'exclusive' ? ' selected' : ''}>&lt;</option>
                    <option value="inclusive"${boundary.comparison === 'inclusive' ? ' selected' : ''}>&le;</option>
                </select>
                <input class="band-upper" type="number" step="any" aria-label="Upper threshold" value="${escapeHtml(boundary.value)}">
                <span>paste</span>
                <input class="band-output" type="${outputType}" step="any" aria-label="Band output" value="${escapeHtml(band.output)}">
                <button type="button" class="remove-band danger">Remove band</button>
            </div>
        `
    }).join('')
    return `
        <div class="bands-list">${bandHtml}</div>
        <button type="button" class="add-band">Add threshold</button>
        <div class="band-row otherwise-row">
            <span class="band-description">All remaining scores</span>
            <span>paste</span>
            <input class="otherwise-output" type="${outputType}" step="any" aria-label="Otherwise output" value="${escapeHtml(conversion.otherwise)}">
        </div>
        <p class="options-help">Drag a threshold by its grip to reorder it, or focus the grip and use the Up and Down arrow keys. Thresholds must increase from top to bottom. Choose &lt; to send an equal score to the next row, or &le; to include it in the current row.</p>
    `
}

function renderRule(rule, index) {
    let conversion = rule.conversion || defaultConversion('continuous_to_discrete_text')
    let conversionEditor = conversion.type === 'continuous_to_continuous'
        ? renderRescaleEditor(conversion)
        : renderDiscreteEditor(conversion)
    return `
        <article class="rule-card${rule.enabled === false ? ' rule-disabled' : ''}" data-rule-index="${index}">
            <div class="rule-heading">
                <div class="rule-title-group">
                    <button type="button" class="rule-drag-handle" aria-label="Drag to reorder rule" title="Drag to reorder"><span aria-hidden="true">⋮⋮</span></button>
                    <h3 class="rule-title">${escapeHtml(rule.label || `Rule ${index + 1}`)}</h3>
                </div>
                <div class="rule-actions">
                    <label><input class="rule-enabled" type="checkbox"${rule.enabled !== false ? ' checked' : ''}> Enabled</label>
                    <button type="button" class="move-rule-up"${index === 0 ? ' disabled' : ''} aria-label="Move rule up">Up</button>
                    <button type="button" class="move-rule-down"${index === draftConfig.rules.length - 1 ? ' disabled' : ''} aria-label="Move rule down">Down</button>
                    <button type="button" class="delete-rule danger">Delete</button>
                </div>
            </div>
            <div class="rule-grid">
                <div class="rule-field rule-field-wide"><label>Rule name</label><input class="rule-label" aria-label="Rule name" type="text" maxlength="100" value="${escapeHtml(rule.label)}"></div>
                <div class="rule-field"><label>Canvas outcome name</label><select class="rule-operator" aria-label="Canvas outcome match mode">${matcherOptions(rule.match && rule.match.operator)}</select></div>
                <div class="rule-field"><label>Match text</label><input class="rule-match-value" aria-label="Canvas outcome match text" type="text" maxlength="200" value="${escapeHtml(rule.match && rule.match.value)}"></div>
                <div class="rule-field rule-field-wide"><label>Conversion</label><select class="rule-conversion-type" aria-label="Conversion type">${conversionOptions(conversion.type)}</select></div>
            </div>
            <div class="conversion-editor">${conversionEditor}</div>
            <div class="rule-error" aria-live="polite"></div>
        </article>
    `
}

function renderRules() {
    let rules = Array.isArray(draftConfig.rules) ? draftConfig.rules : []
    $('#rules-empty').toggle(rules.length === 0)
    $('#rules-list').html(rules.map(renderRule).join(''))
    updateBandDescriptions()
    wireBandSorting()
    updateValidationAndPreview()
}

function updateBandDescriptions() {
    $('#rules-list .rule-card').each((_, cardElement) => {
        let previousBound = ''
        let previousComparison = 'exclusive'
        $(cardElement).find('.band-row[data-band-index]').each((__, bandElement) => {
            let band = $(bandElement)
            let description = previousBound
                ? previousComparison === 'inclusive'
                    ? `${previousBound} < Canvas score`
                    : `${previousBound} ≤ Canvas score`
                : 'Canvas score'
            band.find('.band-description').text(description)
            previousBound = String(band.find('.band-upper').val() || '').trim()
            previousComparison = String(band.find('.band-comparison').val() || 'exclusive')
        })
    })
}

function syncDraftFromDom() {
    let nextRules = []
    $('#rules-list .rule-card').each((_, cardElement) => {
        let card = $(cardElement)
        let index = Number(card.attr('data-rule-index'))
        let previous = draftConfig.rules[index] || defaultRule()
        let type = String(card.find('.rule-conversion-type').val() || '')
        let conversion
        if (type === 'continuous_to_continuous') {
            conversion = {
                type: type,
                inputMin: card.find('.rescale-input-min').val(),
                inputMax: card.find('.rescale-input-max').val(),
                outputStart: card.find('.rescale-output-start').val(),
                outputEnd: card.find('.rescale-output-end').val(),
                clamp: card.find('.rescale-clamp').prop('checked'),
                decimalPlaces: card.find('.rescale-decimals').val()
            }
        } else {
            let bands = []
            card.find('.band-row[data-band-index]').each((__, bandElement) => {
                let band = $(bandElement)
                let boundaryKey = band.find('.band-comparison').val() === 'inclusive'
                    ? 'upperInclusive'
                    : 'upperExclusive'
                bands.push({
                    [boundaryKey]: band.find('.band-upper').val(),
                    output: band.find('.band-output').val()
                })
            })
            conversion = {
                type: type,
                bands: bands,
                otherwise: card.find('.otherwise-output').val()
            }
        }
        nextRules.push({
            id: previous.id,
            label: String(card.find('.rule-label').val() || ''),
            enabled: card.find('.rule-enabled').prop('checked'),
            match: {
                operator: String(card.find('.rule-operator').val() || ''),
                value: String(card.find('.rule-match-value').val() || '')
            },
            conversion: conversion
        })
    })
    draftConfig = { schemaVersion: BsdScoreConversion.CONFIG_SCHEMA_VERSION, rules: nextRules }
}

function currentFallbackValues() {
    return {
        roundUpFrom: BsdScoreConversion.normalizeRoundUpFrom($('#amount').val(), 0.5),
        missingPref: String($('#missing input[name="missing"]:checked').val() || 'skip')
    }
}

function validateDraft(showErrors = true) {
    syncDraftFromDom()
    let result = BsdScoreConversion.validateConfig(draftConfig)
    $('.rule-error').text('')
    if (!result.ok) {
        let match = String(result.error || '').match(/^rules\[(\d+)\]/)
        if (match && showErrors) {
            $(`.rule-card[data-rule-index="${match[1]}"] .rule-error`).text(result.error)
        }
        return result
    }
    draftConfig = result.config
    return result
}

function updateValidationAndPreview(showErrors = true) {
    if (loadedConfigError) {
        $('#rules-warning').text(loadedConfigError)
        $('#preview-result').text(`Cannot preview until the stored rules are repaired: ${loadedConfigError}`)
        return
    }
    let validation = validateDraft(showErrors)
    if (!validation.ok) {
        $('#rules-warning').text(showErrors ? validation.error : '')
        $('#preview-result').text(showErrors
            ? `Cannot preview: ${validation.error}`
            : 'Finish editing this rule to update the preview.')
        return
    }
    let shadowWarnings = BsdScoreConversion.getShadowWarnings(validation.config)
    $('#rules-warning').text(shadowWarnings.join(' '))

    let fallback = currentFallbackValues()
    let snapshotResult = BsdScoreConversion.createSettingsSnapshot({
        roundUpFrom: fallback.roundUpFrom,
        missingPref: fallback.missingPref,
        scoreConversionConfig: validation.config
    })
    if (!snapshotResult.ok) {
        $('#preview-result').text(`Cannot preview: ${snapshotResult.error}`)
        return
    }
    let result = BsdScoreConversion.formatScoreRecord({
        score: $('#preview-score').val(),
        missing: false,
        late: false,
        excused: false
    }, $('#preview-outcome').val(), snapshotResult.snapshot)

    if (result.status === 'paste') {
        let source = result.rule
            ? `${result.rule.label} (${result.rule.conversionType})`
            : result.source === 'legacy_rounding'
                ? 'Fallback rounding (no rule matched)'
                : result.source
        $('#preview-result').text(`Would paste: ${result.value} — ${source}`)
    } else if (result.status === 'skip') {
        $('#preview-result').text(`Would skip: ${result.reason}`)
    } else {
        $('#preview-result').text(`Error: ${result.reason}`)
    }
}

function changeConversionType(index, type) {
    syncDraftFromDom()
    draftConfig.rules[index].conversion = defaultConversion(type)
    renderRules()
    scheduleAutosave(true)
}

function moveRule(index, offset) {
    syncDraftFromDom()
    let destination = index + offset
    if (destination < 0 || destination >= draftConfig.rules.length) {
        return
    }
    let [rule] = draftConfig.rules.splice(index, 1)
    draftConfig.rules.splice(destination, 0, rule)
    renderRules()
    scheduleAutosave(true)
}

function refreshRuleOrderMetadata() {
    let cards = $('#rules-list .rule-card')
    cards.each((index, cardElement) => {
        let card = $(cardElement)
        card.attr('data-rule-index', String(index))
        card.find('.move-rule-up').prop('disabled', index === 0)
        card.find('.move-rule-down').prop('disabled', index === cards.length - 1)
        card.find('.rule-title').text(card.find('.rule-label').val() || `Rule ${index + 1}`)
    })
}

function refreshBandOrderMetadata(list) {
    list.children('.band-row[data-band-index]').each((index, bandElement) => {
        $(bandElement).attr('data-band-index', String(index))
    })
    updateBandDescriptions()
}

function finishBandReorder(list, startingOrder) {
    let endingOrder = list.children('.band-row[data-band-index]').map((_, bandElement) => (
        String($(bandElement).attr('data-band-index'))
    )).get()
    syncDraftFromDom()
    refreshBandOrderMetadata(list)
    updateValidationAndPreview()
    if (startingOrder.join('\n') !== endingOrder.join('\n')) {
        scheduleAutosave(true)
    }
}

function wireBandSorting() {
    $('.bands-list').each((_, listElement) => {
        let list = $(listElement)
        let startingOrder = []
        list.sortable({
            axis: 'y',
            items: '> .band-row[data-band-index]',
            handle: '.band-drag-handle',
            cancel: 'input, textarea, select, option, button:not(.band-drag-handle)',
            distance: 4,
            tolerance: 'pointer',
            forceHelperSize: true,
            forcePlaceholderSize: true,
            placeholder: 'band-sort-placeholder',
            start: (_, ui) => {
                syncDraftFromDom()
                startingOrder = list.children('.band-row[data-band-index]').map((__, bandElement) => (
                    String($(bandElement).attr('data-band-index'))
                )).get()
                ui.item.addClass('band-dragging')
                ui.placeholder.height(ui.item.outerHeight())
            },
            stop: (_, ui) => {
                ui.item.removeClass('band-dragging')
                finishBandReorder(list, startingOrder)
            }
        })
    })
}

function wireRuleSorting() {
    let startingOrder = []
    $('#rules-list').sortable({
        axis: 'y',
        items: '> .rule-card',
        handle: '.rule-drag-handle',
        cancel: 'input, textarea, select, option, button:not(.rule-drag-handle)',
        distance: 4,
        tolerance: 'pointer',
        forcePlaceholderSize: true,
        placeholder: 'rule-sort-placeholder',
        start: (_, ui) => {
            syncDraftFromDom()
            startingOrder = draftConfig.rules.map((rule) => rule.id)
            ui.item.addClass('rule-dragging')
            ui.placeholder.height(ui.item.outerHeight())
        },
        stop: (_, ui) => {
            ui.item.removeClass('rule-dragging')
            syncDraftFromDom()
            refreshRuleOrderMetadata()
            updateValidationAndPreview()
            let nextOrder = draftConfig.rules.map((rule) => rule.id)
            if (startingOrder.join('\n') !== nextOrder.join('\n')) {
                scheduleAutosave(true)
            }
        }
    })
}

function wireRuleEvents() {
    $('#rules-list').on('input change', 'input, select', function (event) {
        let card = $(this).closest('.rule-card')
        let index = Number(card.attr('data-rule-index'))
        if ($(this).hasClass('rule-conversion-type') && event.type === 'change') {
            changeConversionType(index, String($(this).val() || ''))
            return
        }
        syncDraftFromDom()
        card.toggleClass('rule-disabled', !card.find('.rule-enabled').prop('checked'))
        card.find('.rule-title').text(card.find('.rule-label').val() || `Rule ${index + 1}`)
        updateBandDescriptions()
        updateValidationAndPreview(event.type === 'change')
        scheduleAutosave(event.type === 'change')
    })

    $('#rules-list').on('click', '.move-rule-up', function () {
        moveRule(Number($(this).closest('.rule-card').attr('data-rule-index')), -1)
    })
    $('#rules-list').on('click', '.move-rule-down', function () {
        moveRule(Number($(this).closest('.rule-card').attr('data-rule-index')), 1)
    })
    $('#rules-list').on('click', '.delete-rule', function () {
        syncDraftFromDom()
        draftConfig.rules.splice(Number($(this).closest('.rule-card').attr('data-rule-index')), 1)
        renderRules()
        scheduleAutosave(true)
    })
    $('#rules-list').on('click', '.add-band', function () {
        syncDraftFromDom()
        let index = Number($(this).closest('.rule-card').attr('data-rule-index'))
        let conversion = draftConfig.rules[index].conversion
        if (conversion.bands.length >= BsdScoreConversion.MAX_BANDS) {
            setStatus(`A rule can have at most ${BsdScoreConversion.MAX_BANDS} thresholds.`, 'error')
            return
        }
        let previous = conversion.bands[conversion.bands.length - 1]
        let previousBoundary = getDiscreteBandBoundary(previous)
        let parsed = previous ? Number(previousBoundary.value) : 0
        let boundaryKey = previousBoundary.comparison === 'inclusive' ? 'upperInclusive' : 'upperExclusive'
        conversion.bands.push({
            [boundaryKey]: Number.isFinite(parsed) ? parsed + 1 : 1,
            output: conversion.type === 'continuous_to_discrete_text' ? 'VALUE' : 1
        })
        renderRules()
        scheduleAutosave(true)
    })
    $('#rules-list').on('click', '.remove-band', function () {
        syncDraftFromDom()
        let card = $(this).closest('.rule-card')
        let ruleIndex = Number(card.attr('data-rule-index'))
        let bandIndex = Number($(this).closest('.band-row').attr('data-band-index'))
        draftConfig.rules[ruleIndex].conversion.bands.splice(bandIndex, 1)
        renderRules()
        scheduleAutosave(true)
    })
    $('#rules-list').on('keydown', '.band-drag-handle', function (event) {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
            return
        }
        let row = $(this).closest('.band-row[data-band-index]')
        let list = row.closest('.bands-list')
        let destination = event.key === 'ArrowUp'
            ? row.prev('.band-row[data-band-index]')
            : row.next('.band-row[data-band-index]')
        if (destination.length === 0) {
            return
        }
        let startingOrder = list.children('.band-row[data-band-index]').map((_, bandElement) => (
            String($(bandElement).attr('data-band-index'))
        )).get()
        event.preventDefault()
        if (event.key === 'ArrowUp') {
            row.insertBefore(destination)
        } else {
            row.insertAfter(destination)
        }
        finishBandReorder(list, startingOrder)
        row.find('.band-drag-handle').trigger('focus')
    })
}

async function restoreOptions() {
    let items = await chrome.storage.sync.get([
        'roundUpFrom',
        'missingPref',
        BsdScoreConversion.STORAGE_KEY
    ])
    let rounding = BsdScoreConversion.normalizeRoundUpFrom(items.roundUpFrom, 0.5)
    $('#rounding').slider('value', rounding)
    $('#amount').val(rounding)
    $('#amount').removeAttr('aria-invalid')
    updateExplanation(rounding)
    let missing = BsdScoreConversion.normalizeMissingPref(items.missingPref, 'skip')
    $(`#missing input[name="missing"][value="${missing}"]`).prop('checked', true)

    let result = BsdScoreConversion.createSettingsSnapshot(items, {
        configPresent: Object.prototype.hasOwnProperty.call(items, BsdScoreConversion.STORAGE_KEY)
    })
    if (result.ok) {
        draftConfig = cloneValue(result.snapshot.config)
        loadedConfigError = ''
    } else {
        draftConfig = { schemaVersion: BsdScoreConversion.CONFIG_SCHEMA_VERSION, rules: [] }
        loadedConfigError = result.error
        setStatus(`Stored conversion rules are invalid and have not been overwritten: ${result.error}. Reset or create valid rules; valid changes save automatically.`, 'error')
    }
    renderRules()
    optionsRestored = true
    if (!loadedConfigError) {
        setStatus('Settings save automatically.')
    }
}

function wirePageEvents() {
    $('#rounding').slider({
        value: 0.5,
        min: 0.01,
        max: 0.99,
        step: 0.01,
        slide: (_, ui) => {
            $('#amount').val(ui.value)
            updateExplanation(ui.value)
            updateValidationAndPreview()
            scheduleAutosave(false)
        },
        stop: () => {
            scheduleAutosave(true)
        }
    })

    $('#amount').on('input change', (event) => {
        let rawValue = String($('#amount').val() == null ? '' : $('#amount').val()).trim()
        let parsed = BsdScoreConversion.parseFiniteNumber(rawValue)
        let value = parsed.ok
            ? BsdScoreConversion.normalizeRoundUpFrom(parsed.value, 0.5)
            : 0.5
        let isValid = parsed.ok && parsed.value >= 0.01 && parsed.value <= 0.99
        if (isValid) {
            $('#rounding').slider('value', value)
            $('#amount').removeAttr('aria-invalid')
        } else if (event.type === 'change') {
            $('#amount').attr('aria-invalid', 'true')
        }
        updateExplanation(value)
        updateValidationAndPreview()
        scheduleAutosave(event.type === 'change')
    })
    $('#missing').on('change', 'input[name="missing"]', () => {
        updateValidationAndPreview()
        scheduleAutosave(true)
    })
    $('#preview-outcome, #preview-score').on('input', updateValidationAndPreview)

    $('#add-rule').on('click', () => {
        syncDraftFromDom()
        if (draftConfig.rules.length >= BsdScoreConversion.MAX_RULES) {
            setStatus(`You can save at most ${BsdScoreConversion.MAX_RULES} rules.`, 'error')
            return
        }
        draftConfig.rules.push(defaultRule())
        loadedConfigError = ''
        renderRules()
        scheduleAutosave(true)
    })
    $('#reset-rules').on('click', () => {
        if (!window.confirm('Replace the current rules with the BSD defaults and save them immediately?')) {
            return
        }
        draftConfig = BsdScoreConversion.getDefaultConfig()
        loadedConfigError = ''
        renderRules()
        scheduleAutosave(true)
    })

    if (window.history.length > 1) {
        $('#back').text('Back').on('click', async () => {
            await scheduleAutosave(true)
            window.history.go(-1)
        })
    } else {
        $('#back').text('Close tab').on('click', async () => {
            await scheduleAutosave(true)
            window.close()
        })
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            scheduleAutosave(true)
        }
    })

    wireRuleEvents()
    wireRuleSorting()
}

$(async () => {
    wirePageEvents()
    await restoreOptions()
})

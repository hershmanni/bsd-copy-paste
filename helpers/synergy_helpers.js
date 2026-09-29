;(function initializeSynergyGradebookClear(root) {
  const CLEAR_TOKEN = '! !ex';
  const LOG_SUMMARY = false;
  const INPUT_LOOKUP_RETRIES = 4;
  const LONG_TASK_BUDGET_MS = 50;

  function normalizeText(value) {
    return String(value == null ? '' : value)
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isMiSentinelScore(value) {
    const normalized = normalizeText(value);
    return (
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) &&
      Math.abs(Number(normalized) - 0.49) < 1e-9
    );
  }

  function getDocs() {
    const docs = [document];
    try {
      for (let i = 0; i < window.frames.length; i++) {
        try {
          if (window.frames[i]?.document) docs.push(window.frames[i].document);
        } catch (_) {}
      }
    } catch (_) {}
    return docs;
  }

  function getHeaderTemplateType(headerCell) {
    const templateNode = headerCell?.querySelector('[data-options*="dxTemplate"]');
    const options = String(templateNode?.getAttribute('data-options') || '');
    if (options.includes('assignmentHeaderNoScoreEntryTemplate')) return 'comment';
    if (options.includes('standardsAssignmentHeaderTemplate')) return 'standards_assignment';
    if (options.includes('standardsHeaderTemplate')) return 'standards';
    if (options.includes('assignmentHeaderTemplate')) return 'assignment';
    return '';
  }

  function getHeaderLabel(headerCell) {
    if (!headerCell) return '';
    const assignmentTitle = normalizeText(headerCell.querySelector('.assignment-title span')?.textContent);
    if (assignmentTitle) return assignmentTitle;
    const bandLabel = normalizeText(headerCell.querySelector('.header-cell.band-cell')?.textContent);
    if (bandLabel) return bandLabel;
    const text = normalizeText(headerCell.textContent);
    if (text) return text;
    return normalizeText(headerCell.getAttribute('aria-label')).replace(/^column\s+/i, '');
  }

  function getHeaderBandRanges(headerRows) {
    if (!headerRows || headerRows.length < 2) return [];

    const ranges = [];
    let cursor = 0;
    headerRows[0].querySelectorAll('td[role="columnheader"]').forEach((cell) => {
      const rowSpan = Number(cell.getAttribute('rowspan') || 1);
      const colSpan = Number(cell.getAttribute('colspan') || 1);
      if (rowSpan >= 2) return;

      ranges.push({
        start: cursor,
        end: cursor + colSpan - 1,
        key: `band-${ranges.length}`
      });
      cursor += colSpan;
    });
    return ranges;
  }

  function getBandKeyForLeafIndex(leafIndex, bandRanges) {
    return bandRanges.find((band) => leafIndex >= band.start && leafIndex <= band.end)?.key || '';
  }

  function buildHeaderMetaById(hostDoc) {
    const metaById = Object.create(null);
    const headerRows = Array.from(hostDoc.querySelectorAll('.dx-datagrid-headers table tr'));
    if (headerRows.length === 0) return metaById;

    hostDoc.querySelectorAll('.dx-datagrid-headers table td[role="columnheader"][id]').forEach((cell) => {
      const id = String(cell.getAttribute('id') || '');
      if (!id) return;
      metaById[id] = {
        label: getHeaderLabel(cell),
        templateType: getHeaderTemplateType(cell),
        bandKey: ''
      };
    });

    const leafHeaders = Array.from(
      headerRows[headerRows.length - 1].querySelectorAll('td[role="columnheader"][id]')
    );
    const bandRanges = getHeaderBandRanges(headerRows);
    leafHeaders.forEach((cell, leafIndex) => {
      const id = String(cell.getAttribute('id') || '');
      if (!id) return;
      if (!metaById[id]) {
        metaById[id] = {
          label: getHeaderLabel(cell),
          templateType: getHeaderTemplateType(cell),
          bandKey: ''
        };
      }
      metaById[id].bandKey = getBandKeyForLeafIndex(leafIndex, bandRanges);
    });
    return metaById;
  }

  function buildCommentColumnMap(scoreTable, hostDoc) {
    const firstDataRow = Array.from(scoreTable.querySelectorAll('tr[aria-rowindex]'))
      .find((row) => row.querySelector('td[aria-colindex]'));
    if (!firstDataRow) return {};

    const headerMetaById = buildHeaderMetaById(hostDoc);
    const columns = Array.from(firstDataRow.querySelectorAll('td[aria-colindex]'))
      .map((cell, order) => {
        const colIndex = String(cell.getAttribute('aria-colindex') || '').trim();
        const headerId = String(cell.getAttribute('aria-describedby') || '').trim();
        const meta = headerMetaById[headerId] || {};
        return {
          colIndex,
          order,
          bandKey: String(meta.bandKey || ''),
          isComment: (
            meta.templateType === 'comment' ||
            normalizeText(meta.label).toLowerCase() === 'cmt' ||
            Boolean(cell.querySelector('.cell-flag.cmt-code'))
          )
        };
      })
      .filter((column) => column.colIndex);

    const map = Object.create(null);
    const columnsByBand = Object.create(null);
    columns.forEach((column) => {
      if (!column.bandKey) return;
      if (!columnsByBand[column.bandKey]) columnsByBand[column.bandKey] = [];
      columnsByBand[column.bandKey].push(column);
    });

    Object.values(columnsByBand).forEach((group) => {
      const commentColumns = group.filter((column) => column.isComment);
      group.filter((column) => !column.isComment).forEach((column) => {
        const commentColumn = commentColumns
          .slice()
          .sort((left, right) => Math.abs(left.order - column.order) - Math.abs(right.order - column.order))[0];
        if (commentColumn) map[column.colIndex] = commentColumn.colIndex;
      });
    });

    // Older/single-row gradebook headers do not expose band ownership. In that
    // layout, a Cmt column applies to the contiguous score columns on its left.
    columns.forEach((column, index) => {
      if (!column.isComment) return;
      for (let leftIndex = index - 1; leftIndex >= 0; leftIndex--) {
        const leftColumn = columns[leftIndex];
        if (leftColumn.isComment) break;
        if (leftColumn.bandKey && column.bandKey && leftColumn.bandKey !== column.bandKey) break;
        if (!map[leftColumn.colIndex]) map[leftColumn.colIndex] = column.colIndex;
      }
    });

    return map;
  }

  function chooseClearColumnIndexes(cellStates, commentColByScoreCol) {
    const cells = Array.isArray(cellStates) ? cellStates : [];
    const commentMap = commentColByScoreCol || {};
    const commentColumns = new Set(Object.values(commentMap).map(String));
    const commentTargets = new Set();
    const scoreTargets = new Set();
    const cellsByColumn = new Map(
      cells.map((cell) => [String(cell.colIndex || ''), cell])
    );

    cells.forEach((cell) => {
      const colIndex = String(cell.colIndex || '');
      if (colIndex && cell.editable && cell.hasScore && !commentColumns.has(colIndex)) {
        scoreTargets.add(colIndex);

        // In a standards-mode assignment, Synergy stores the assignment-level
        // Mi value separately from each visible standard score. Clear that
        // companion record first or its hidden 0.49 value can recreate the
        // standard score after Save All and refresh.
        const commentColIndex = String(commentMap[colIndex] || '');
        const commentCell = cellsByColumn.get(commentColIndex);
        if (
          commentCell?.editable &&
          (commentCell.hasComment || commentCell.hasExcused || isMiSentinelScore(cell.scoreValue))
        ) {
          commentTargets.add(commentColIndex);
        }
      }
    });

    cells.filter((cell) => cell.hasComment || cell.hasExcused).forEach((flaggedCell) => {
      const commentColIndex = String(flaggedCell.colIndex || '');
      if (flaggedCell.editable && commentColIndex) {
        commentTargets.add(commentColIndex);
        return;
      }

      const candidates = cells
        .filter((cell) => (
          cell.editable &&
          String(commentMap[String(cell.colIndex || '')] || '') === commentColIndex
        ))
        .sort((left, right) => Number(right.colIndex) - Number(left.colIndex));

      if (candidates.some((cell) => scoreTargets.has(String(cell.colIndex)))) return;
      if (candidates.length > 0) {
        scoreTargets.add(String(candidates[0].colIndex));
      }
    });

    const orderedColumns = cells
      .map((cell) => String(cell.colIndex || ''))
      .filter((colIndex, index, all) => all.indexOf(colIndex) === index);

    return [
      ...orderedColumns.filter((colIndex) => commentTargets.has(colIndex)),
      ...orderedColumns.filter((colIndex) => (
        scoreTargets.has(colIndex) && !commentTargets.has(colIndex)
      ))
    ];
  }

  function collectClearTargets(scoreTable, hostDoc) {
    const commentColByScoreCol = buildCommentColumnMap(scoreTable, hostDoc);
    const targets = [];

    scoreTable.querySelectorAll('tr[aria-rowindex]').forEach((row) => {
      const cells = Array.from(row.querySelectorAll('td[aria-colindex]')).map((cell) => {
        const wrap = cell.querySelector('div.asgn-cell-wrap');
        return {
          colIndex: String(cell.getAttribute('aria-colindex') || ''),
          editable: Boolean(wrap && !wrap.classList.contains('cell-disabled')),
          scoreValue: normalizeText(cell.querySelector('.asgn-cell .score')?.textContent),
          commentValue: normalizeText(cell.querySelector('.cell-flag.cmt-code')?.textContent),
          hasExcused: Boolean(cell.querySelector('.cell-flag.excused')),
          wrap
        };
      });

      cells.forEach((cell) => {
        cell.hasScore = Boolean(cell.scoreValue);
        cell.hasComment = Boolean(cell.commentValue);
      });

      const byColumn = new Map(cells.map((cell) => [cell.colIndex, cell]));
      chooseClearColumnIndexes(cells, commentColByScoreCol).forEach((colIndex) => {
        const target = byColumn.get(colIndex);
        if (target?.wrap) targets.push(target.wrap);
      });
    });
    return targets;
  }

  function waitForNextFrame(ownerDocument) {
    const frame = ownerDocument?.defaultView?.requestAnimationFrame || root.requestAnimationFrame;
    if (typeof frame === 'function') {
      return new Promise((resolve) => frame.call(ownerDocument?.defaultView || root, resolve));
    }
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function yieldToMainThread() {
    if (root.scheduler?.yield) {
      await root.scheduler.yield();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function getEditableInput(wrap) {
    wrap.click();
    for (let retry = 0; retry < INPUT_LOOKUP_RETRIES; retry++) {
      const input = wrap.querySelector('input');
      if (input) return input;
      await waitForNextFrame(wrap.ownerDocument);
    }
    return null;
  }

  async function clearSynergyGradebook() {
    const hostDoc = getDocs().find((doc) => doc.querySelector('.dx-datagrid-rowsview table'));
    const scoreTable = hostDoc?.querySelector('.dx-datagrid-rowsview table');
    if (!hostDoc || !scoreTable) {
      return { visibleCells: 0, targeted: 0, changed: 0, noInput: 0, failed: 0 };
    }

    const visibleCells = scoreTable.querySelectorAll('div.asgn-cell-wrap').length;
    const targets = collectClearTargets(scoreTable, hostDoc);
    let changed = 0;
    let noInput = 0;
    let failed = 0;
    let deadline = performance.now() + LONG_TASK_BUDGET_MS;

    for (const wrap of targets) {
      try {
        const input = await getEditableInput(wrap);
        if (!input || input.disabled || input.readOnly) {
          noInput++;
          continue;
        }

        input.value = CLEAR_TOKEN;
        const EventCtor = input.ownerDocument?.defaultView?.Event || Event;
        input.dispatchEvent(new EventCtor('input', { bubbles: true }));
        input.dispatchEvent(new EventCtor('change', { bubbles: true }));
        input.blur();
        changed++;

        // Let Synergy commit and remove the editor before opening another cell.
        await waitForNextFrame(input.ownerDocument);
        if (performance.now() >= deadline) {
          await yieldToMainThread();
          deadline = performance.now() + LONG_TASK_BUDGET_MS;
        }
      } catch (_) {
        failed++;
      }
    }

    const summary = { visibleCells, targeted: targets.length, changed, noInput, failed };
    if (LOG_SUMMARY) console.log(summary);
    return summary;
  }

  const api = {
    CLEAR_TOKEN,
    buildCommentColumnMap,
    chooseClearColumnIndexes,
    collectClearTargets,
    isMiSentinelScore,
    clearSynergyGradebook
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
    return;
  }

  root.BsdSynergyGradebookClear = api;
  void clearSynergyGradebook().catch(() => {
    if (LOG_SUMMARY) console.warn('Synergy gradebook clear failed.');
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);

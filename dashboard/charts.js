'use strict';

(function (global) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PALETTE = [
    '#1E40AF',
    '#D97706',
    '#056B61',
    '#2563EB',
    '#B45309',
    '#0F766E',
    '#4338CA',
    '#DC2626',
  ];

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
    return node;
  }

  function makeLegend(series) {
    const legend = el('div', undefined, 'chart-legend');
    for (const [idx, item] of series.entries()) {
      const chip = el('span', undefined, 'legend-item');
      const color = item.color || PALETTE[idx % PALETTE.length];
      const swatchClass = 'legend-swatch' + (item.dashed ? ' dashed' : item.line ? ' line' : '');
      const swatch = el('i', undefined, swatchClass);
      if (item.dashed) swatch.style.borderColor = color;
      else swatch.style.background = color;
      chip.append(swatch, document.createTextNode(item.label));
      legend.append(chip);
    }
    return legend;
  }

  function renderEmpty(container, message) {
    const box = el('p', message || 'No data matches the current selection.', 'muted chart-empty');
    container.replaceChildren(box);
  }

  function renderColumnChart(container, config) {
    const items = config.items || [];
    if (!items.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const maxVal = Math.max(1, ...items.map((item) => Number(item.value || 0)));
    const wrap = el('div', undefined, 'viz-wrap');
    const readout = el('p', config.defaultPrompt || 'Click or hover any bar to inspect exact values.', 'chart-detail');
    const scroller = el('div', undefined, 'chart-scroll');
    const frame = el('div', undefined, 'col-chart-frame');

    const yAxis = el('div', undefined, 'col-y-axis');
    for (const frac of [1, 0.75, 0.5, 0.25, 0]) {
      yAxis.append(el('span', formatValue(maxVal * frac)));
    }

    const plot = el('div', undefined, 'col-chart-plot' + (items.length > 45 ? ' dense' : ''));
    plot.style.setProperty('--bar-count', String(items.length));

    const hasSecondary = items.some((item) => item.secondaryValue !== undefined && item.secondaryValue !== null);
    const hasAverageLine = config.averageLine && Number(config.averageLine.value) > 0;
    const secondaryColor = config.secondaryColor || '#056B61';
    let overlaySvg = null;
    if (hasSecondary || hasAverageLine) {
      overlaySvg = svgEl('svg', {
        class: 'col-chart-overlay',
        viewBox: '0 0 1000 170',
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
      });
    }

    const secValues = items.map((item) => Number(item.secondaryValue || 0));
    const maxSec = Math.max(0.0001, ...secValues);
    const points = [];

    items.forEach((item, idx) => {
      const value = Number(item.value || 0);
      const pct = Math.max(value > 0 ? 2 : 0.6, (value / maxVal) * 100);
      const btn = el('button', undefined, 'col-bar-btn');
      btn.type = 'button';
      if (item.active) btn.setAttribute('aria-pressed', 'true');
      else btn.setAttribute('aria-pressed', 'false');

      const detailText = item.detail || `${item.label}: ${formatValue(value)}`;
      btn.title = detailText;
      btn.setAttribute('aria-label', detailText);

      const barTrack = el('span', undefined, 'col-bar-track');
      const barFill = el('i', undefined, 'col-bar-fill');
      barFill.style.height = pct.toFixed(2) + '%';
      if (item.color) barFill.style.setProperty('--bar-color', item.color);
      barTrack.append(barFill);

      const xLbl = el('span', item.shortLabel ?? '', 'col-x-label');
      btn.append(barTrack, xLbl);

      const activate = () => {
        plot.querySelectorAll('.col-bar-btn[aria-pressed="true"]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
        readout.textContent = detailText;
        if (config.onSelect) config.onSelect(item, idx);
      };
      btn.addEventListener('click', activate);
      btn.addEventListener('mouseenter', () => {
        readout.textContent = detailText;
      });
      plot.append(btn);

      if (hasSecondary) {
        const x = ((idx + 0.5) / items.length) * 1000;
        const y = 170 - (Number(item.secondaryValue || 0) / maxSec) * 162;
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
    });

    if (overlaySvg && hasSecondary && points.length > 1) {
      const ptsStr = points.join(' ');
      overlaySvg.append(svgEl('polyline', {
        fill: 'none',
        stroke: '#ffffff',
        'stroke-width': '5.5',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'vector-effect': 'non-scaling-stroke',
        points: ptsStr,
      }));
      overlaySvg.append(svgEl('polyline', {
        fill: 'none',
        stroke: secondaryColor,
        'stroke-width': '2.5',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'vector-effect': 'non-scaling-stroke',
        points: ptsStr,
      }));
      if (points.length <= 45) {
        for (const pt of points) {
          const [cx, cy] = pt.split(',');
          overlaySvg.append(svgEl('circle', {
            cx,
            cy,
            r: '4',
            fill: secondaryColor,
            stroke: '#ffffff',
            'stroke-width': '1.5',
          }));
        }
      }
    }

    if (overlaySvg && hasAverageLine) {
      const avgVal = Number(config.averageLine.value);
      const avgColor = config.averageLine.color || '#1E40AF';
      const avgPct = Math.min(100, Math.max(0, (avgVal / maxVal) * 100));
      const y = 170 - (avgPct / 100) * 170;
      overlaySvg.append(svgEl('line', {
        x1: '0',
        y1: y.toFixed(1),
        x2: '1000',
        y2: y.toFixed(1),
        stroke: avgColor,
        'stroke-width': '2',
        'stroke-dasharray': '7 5',
        'vector-effect': 'non-scaling-stroke',
      }));
      if (config.averageLine.label) {
        const badge = el('span', config.averageLine.label, 'col-avg-badge');
        badge.style.color = avgColor;
        badge.style.borderColor = avgColor;
        badge.style.top = Math.max(4, Math.min(150, 8 + y - 11)).toFixed(1) + 'px';
        plot.append(badge);
      }
    }

    if (overlaySvg) {
      plot.append(overlaySvg);
    }

    frame.append(yAxis, plot);
    if (hasSecondary && typeof config.secondaryFormat === 'function') {
      const yAxisRight = el('div', undefined, 'col-y-axis col-y-axis-right');
      yAxisRight.style.color = secondaryColor;
      for (const frac of [1, 0.75, 0.5, 0.25, 0]) {
        yAxisRight.append(el('span', config.secondaryFormat(maxSec * frac)));
      }
      frame.append(yAxisRight);
    }
    scroller.append(frame);
    if (config.legend) wrap.append(makeLegend(config.legend));
    wrap.append(scroller, readout);
    container.replaceChildren(wrap);
  }

  function renderStackedColumnChart(container, config) {
    const items = config.items || [];
    const series = config.series || [];
    if (!items.length || !series.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const totals = items.map((item) =>
      series.reduce((sum, s) => sum + Math.max(0, Number(item.values?.[s.key] || 0)), 0)
    );
    const maxTotal = Math.max(1, ...totals);
    const hasSecondary = items.some((item) => item.secondaryValue !== undefined && item.secondaryValue !== null);
    const secondaryColor = config.secondaryColor || '#1E40AF';

    const wrap = el('div', undefined, 'viz-wrap');
    const legendItems = hasSecondary && config.secondaryLabel
      ? [...series, { label: config.secondaryLabel, color: secondaryColor, line: true }]
      : series;
    wrap.append(makeLegend(legendItems));

    const readout = el('p', config.defaultPrompt || 'Select a bar to inspect segment totals.', 'chart-detail');
    const scroller = el('div', undefined, 'chart-scroll');
    const frame = el('div', undefined, 'col-chart-frame');

    const yAxis = el('div', undefined, 'col-y-axis');
    for (const frac of [1, 0.75, 0.5, 0.25, 0]) {
      yAxis.append(el('span', formatValue(maxTotal * frac)));
    }

    const plot = el('div', undefined, 'col-chart-plot' + (items.length > 45 ? ' dense' : ''));
    const secValues = items.map((item) => Number(item.secondaryValue || 0));
    const maxSec = Math.max(0.0001, ...secValues);
    const points = [];

    items.forEach((item, idx) => {
      const total = totals[idx];
      const btn = el('button', undefined, 'col-bar-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', 'false');

      const parts = series.map((s) => `${s.label}: ${formatValue(Number(item.values?.[s.key] || 0))}`).join(' · ');
      const detailText = item.detail || `${item.label} (${formatValue(total)}) — ${parts}`;
      btn.title = detailText;
      btn.setAttribute('aria-label', detailText);

      const barTrack = el('span', undefined, 'col-bar-track stacked');
      const stackWrap = el('span', undefined, 'col-stack-wrap');
      const stackPct = total > 0 ? Math.max(2, (total / maxTotal) * 100) : 0;
      stackWrap.style.height = stackPct.toFixed(2) + '%';

      for (const [sIdx, s] of series.entries()) {
        const v = Math.max(0, Number(item.values?.[s.key] || 0));
        const seg = el('i', undefined, 'col-stack-seg');
        seg.style.height = total > 0 ? ((v / total) * 100).toFixed(2) + '%' : '0%';
        seg.style.background = s.color || PALETTE[sIdx % PALETTE.length];
        stackWrap.append(seg);
      }

      barTrack.append(stackWrap);
      btn.append(barTrack, el('span', item.shortLabel ?? '', 'col-x-label'));

      btn.addEventListener('click', () => {
        plot.querySelectorAll('.col-bar-btn[aria-pressed="true"]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
        readout.textContent = detailText;
      });
      btn.addEventListener('mouseenter', () => {
        readout.textContent = detailText;
      });
      plot.append(btn);

      if (hasSecondary) {
        const x = ((idx + 0.5) / items.length) * 1000;
        const y = 170 - (Number(item.secondaryValue || 0) / maxSec) * 162;
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
    });

    if (hasSecondary && points.length > 1) {
      const overlaySvg = svgEl('svg', {
        class: 'col-chart-overlay',
        viewBox: '0 0 1000 170',
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
      });
      const ptsStr = points.join(' ');
      overlaySvg.append(svgEl('polyline', {
        fill: 'none',
        stroke: '#ffffff',
        'stroke-width': '5.5',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'vector-effect': 'non-scaling-stroke',
        points: ptsStr,
      }));
      overlaySvg.append(svgEl('polyline', {
        fill: 'none',
        stroke: secondaryColor,
        'stroke-width': '2.5',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'vector-effect': 'non-scaling-stroke',
        points: ptsStr,
      }));
      if (points.length <= 45) {
        for (const pt of points) {
          const [cx, cy] = pt.split(',');
          overlaySvg.append(svgEl('circle', {
            cx,
            cy,
            r: '4',
            fill: secondaryColor,
            stroke: '#ffffff',
            'stroke-width': '1.5',
          }));
        }
      }
      plot.append(overlaySvg);
    }

    frame.append(yAxis, plot);
    if (hasSecondary && typeof config.secondaryFormat === 'function') {
      const yAxisRight = el('div', undefined, 'col-y-axis col-y-axis-right');
      yAxisRight.style.color = secondaryColor;
      for (const frac of [1, 0.75, 0.5, 0.25, 0]) {
        yAxisRight.append(el('span', config.secondaryFormat(maxSec * frac)));
      }
      frame.append(yAxisRight);
    }
    scroller.append(frame);
    wrap.append(scroller, readout);
    container.replaceChildren(wrap);
  }

  function renderGroupedBarChart(container, config) {
    const groups = config.groups || [];
    const series = config.series || [];
    if (!groups.length || !series.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const maxVal = Math.max(
      1,
      ...groups.flatMap((g) => series.map((s) => Number(g.values?.[s.key] || 0)))
    );
    const maxBySeries = Object.fromEntries(series.map((s) => [
      s.key,
      Math.max(1, ...groups.map((g) => Number(g.values?.[s.key] || 0))),
    ]));

    const wrap = el('div', undefined, 'viz-wrap');
    wrap.append(makeLegend(series));
    const readout = el('p', config.defaultPrompt || 'Hover or click a group to compare values.', 'chart-detail');
    const scroller = el('div', undefined, 'chart-scroll');
    const grid = el('div', undefined, 'grouped-chart');

    groups.forEach((group) => {
      const btn = el('button', undefined, 'grouped-col');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', 'false');
      const breakdown = series.map((s) => {
        const fmt = s.format || formatValue;
        return `${s.label}: ${fmt(Number(group.values?.[s.key] || 0))}`;
      }).join(' · ');
      const detailText = group.detail || `${group.label} — ${breakdown}`;
      btn.title = detailText;
      btn.setAttribute('aria-label', detailText);

      const bars = el('span', undefined, 'grouped-bars');
      series.forEach((s, sIdx) => {
        const val = Math.max(0, Number(group.values?.[s.key] || 0));
        const scaleMax = config.scaleEachSeries ? maxBySeries[s.key] : maxVal;
        const pct = val > 0 ? Math.max(2.5, (val / scaleMax) * 100) : 0;
        const bar = el('i', undefined, 'grouped-bar-item');
        bar.style.height = pct.toFixed(2) + '%';
        bar.style.background = s.color || PALETTE[sIdx % PALETTE.length];
        bar.title = `${s.label}: ${(s.format || formatValue)(val)}`;
        bars.append(bar);
      });

      const lbl = el('span', group.label, 'grouped-label');
      btn.append(bars, lbl);
      if (group.sublabel) btn.append(el('small', group.sublabel, 'grouped-sublabel'));

      btn.addEventListener('click', () => {
        grid.querySelectorAll('.grouped-col[aria-pressed="true"]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
        readout.textContent = detailText;
        if (config.onSelect) config.onSelect(group);
      });
      btn.addEventListener('mouseenter', () => {
        readout.textContent = detailText;
      });
      grid.append(btn);
    });

    scroller.append(grid);
    wrap.append(scroller, readout);
    container.replaceChildren(wrap);
  }

  function renderHorizontalBarChart(container, config) {
    const items = config.items || [];
    if (!items.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const maxVal = Math.max(0.0001, ...items.map((item) => Number(item.value || 0)));
    const list = el('div', undefined, 'hbar-list');

    items.forEach((item, idx) => {
      const value = Number(item.value || 0);
      const pct = Math.max(value > 0 ? 2 : 0, Math.min(100, (value / maxVal) * 100));
      const row = el(config.onClick ? 'button' : 'div', undefined, 'hbar-row' + (config.onClick ? ' interactive' : ''));
      if (config.onClick) {
        row.type = 'button';
        if (item.active) row.setAttribute('aria-pressed', 'true');
        row.addEventListener('click', () => config.onClick(item, idx));
      }
      if (item.detail) row.title = item.detail;

      const head = el('div', undefined, 'hbar-head');
      const titleGroup = el('div', undefined, 'hbar-title-group');
      if (config.ranked) titleGroup.append(el('span', String(idx + 1), 'hbar-rank'));
      const textCol = el('div', undefined, 'hbar-text');
      textCol.append(el('strong', item.label, 'hbar-label'));
      if (item.sublabel) textCol.append(el('small', item.sublabel, 'hbar-sublabel'));
      titleGroup.append(textCol);

      const metricsCol = el('div', undefined, 'hbar-metrics');
      metricsCol.append(el('strong', formatValue(value), 'hbar-val'));
      if (item.subValue) metricsCol.append(el('small', item.subValue, 'hbar-subval'));

      head.append(titleGroup, metricsCol);

      const track = el('div', undefined, 'hbar-track');
      const fill = el('div', undefined, 'hbar-fill');
      fill.style.width = pct.toFixed(2) + '%';
      fill.style.background = item.color || config.color || PALETTE[0];
      track.append(fill);

      row.append(head, track);
      list.append(row);
    });

    container.replaceChildren(list);
  }

  function renderDonutChart(container, config) {
    const rawItems = (config.items || []).filter((item) => Number(item.value || 0) > 0);
    if (!rawItems.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const total = rawItems.reduce((sum, item) => sum + Number(item.value || 0), 0);
    const wrap = el('div', undefined, 'donut-wrap');

    const radius = 54;
    const circumference = 2 * Math.PI * radius;
    const svg = svgEl('svg', { viewBox: '0 0 140 140', class: 'donut-svg', role: 'img', 'aria-label': config.ariaLabel || 'Breakdown chart' });
    svg.append(svgEl('circle', {
      cx: 70,
      cy: 70,
      r: radius,
      fill: 'none',
      stroke: '#e9eef6',
      'stroke-width': 18,
    }));

    let offset = 0;
    rawItems.forEach((item, idx) => {
      const val = Number(item.value || 0);
      const frac = val / total;
      const segLen = frac * circumference;
      const color = item.color || PALETTE[idx % PALETTE.length];
      const circle = svgEl('circle', {
        cx: 70,
        cy: 70,
        r: radius,
        fill: 'none',
        stroke: color,
        'stroke-width': 18,
        'stroke-dasharray': `${segLen.toFixed(2)} ${(circumference - segLen).toFixed(2)}`,
        'stroke-dashoffset': (-offset).toFixed(2),
        transform: 'rotate(-90 70 70)',
      });
      const title = svgEl('title');
      title.textContent = `${item.label}: ${formatValue(val)} (${(frac * 100).toFixed(1)}%)`;
      circle.append(title);
      svg.append(circle);
      offset += segLen;
    });

    const svgBox = el('div', undefined, 'donut-svg-box');
    const center = el('div', undefined, 'donut-center');
    center.append(
      el('span', config.centerLabel || 'Total'),
      el('strong', config.centerValue || formatValue(total)),
    );
    svgBox.append(svg, center);

    const legend = el('div', undefined, 'donut-legend');
    rawItems.forEach((item, idx) => {
      const val = Number(item.value || 0);
      const pct = ((val / total) * 100).toFixed(1) + '%';
      const color = item.color || PALETTE[idx % PALETTE.length];
      const row = el(config.onClick ? 'button' : 'div', undefined, 'donut-legend-row' + (config.onClick ? ' interactive' : ''));
      if (config.onClick) {
        row.type = 'button';
        row.addEventListener('click', () => config.onClick(item));
      }
      const left = el('span', undefined, 'donut-legend-label');
      const dot = el('i', undefined, 'legend-swatch');
      dot.style.background = color;
      left.append(dot, document.createTextNode(item.label));
      const right = el('span', `${formatValue(val)} · ${pct}`, 'donut-legend-val');
      row.append(left, right);
      legend.append(row);
    });

    wrap.append(svgBox, legend);
    container.replaceChildren(wrap);
  }

  function renderHeatmap(container, config) {
    const rows = config.rows || [];
    const cols = config.cols || [];
    const getCell = config.getCell;
    if (!rows.length || !cols.length || !getCell) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const cells = [];
    let maxVal = 0;
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < cols.length; c++) {
        const cell = getCell(r, c) || { value: 0 };
        const val = Number(cell.value || 0);
        if (val > maxVal) maxVal = val;
        cells.push({ r, c, val, cell });
      }
    }
    if (maxVal <= 0) {
      renderEmpty(container, config.emptyMessage);
      return;
    }

    const wrap = el('div', undefined, 'viz-wrap');
    const readout = el('p', config.defaultPrompt || 'Select a cell to inspect day & hour metrics.', 'chart-detail');
    const scroller = el('div', undefined, 'chart-scroll');
    const grid = el('div', undefined, 'heatmap-grid');
    grid.style.gridTemplateColumns = `44px repeat(${cols.length}, minmax(0, 1fr))`;

    grid.append(el('div', '', 'heatmap-corner'));
    for (const col of cols) {
      grid.append(el('div', col, 'heatmap-col-head'));
    }

    const palette = config.ramp || ['#eef4ff', '#bfdbfe', '#60a5fa', '#2563eb', '#1e40af'];
    const pickColor = (val) => {
      if (val <= 0) return '#f1f5f9';
      const ratio = val / maxVal;
      const idx = Math.min(palette.length - 1, Math.floor(ratio * palette.length));
      return palette[idx];
    };

    for (let r = 0; r < rows.length; r++) {
      grid.append(el('div', rows[r], 'heatmap-row-head'));
      for (let c = 0; c < cols.length; c++) {
        const item = cells[r * cols.length + c];
        const btn = el('button', undefined, 'heatmap-cell');
        btn.type = 'button';
        btn.style.background = pickColor(item.val);
        if (item.val / maxVal > 0.55) btn.classList.add('dark-cell');
        const detail = item.cell.detail || `${rows[r]} ${cols[c]}:00 — ${formatValue(item.val)}`;
        btn.title = detail;
        btn.setAttribute('aria-label', detail);
        btn.addEventListener('click', () => {
          grid.querySelectorAll('.heatmap-cell[aria-pressed="true"]').forEach((n) => n.setAttribute('aria-pressed', 'false'));
          btn.setAttribute('aria-pressed', 'true');
          readout.textContent = detail;
        });
        btn.addEventListener('mouseenter', () => {
          readout.textContent = detail;
        });
        grid.append(btn);
      }
    }

    const scaleBar = el('div', undefined, 'heatmap-scale');
    scaleBar.append(el('span', 'Low'));
    for (const color of palette) {
      const sw = el('i');
      sw.style.background = color;
      scaleBar.append(sw);
    }
    scaleBar.append(el('span', `Peak (${formatValue(maxVal)})`));

    scroller.append(grid);
    wrap.append(scroller, scaleBar, readout);
    container.replaceChildren(wrap);
  }

  function renderMedallionFunnel(container, config) {
    const stages = config.stages || [];
    if (!stages.length) {
      renderEmpty(container, config.emptyMessage);
      return;
    }
    const formatValue = config.formatValue || ((v) => String(v));
    const maxVal = Math.max(1, ...stages.map((s) => Number(s.value || 0)));
    const wrap = el('div', undefined, 'funnel-grid');

    stages.forEach((stage, idx) => {
      const btn = el('button', undefined, 'funnel-stage');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(stage.key === config.activeStage));
      btn.style.setProperty('--stage-color', stage.color || PALETTE[idx % PALETTE.length]);
      btn.addEventListener('click', () => {
        if (config.onSelect) config.onSelect(stage.key);
      });

      const head = el('div', undefined, 'funnel-head');
      head.append(el('span', stage.label, 'funnel-badge'), el('small', stage.pct ?? '', 'funnel-pct'));
      const val = el('strong', stage.value === null || stage.value === undefined ? '—' : formatValue(Number(stage.value)), 'funnel-value');
      const sub = el('p', stage.subtitle || '', 'funnel-sub');

      const barWrap = el('div', undefined, 'funnel-track');
      const bar = el('div', undefined, 'funnel-fill');
      const ratio = stage.value ? Math.max(4, (Number(stage.value) / maxVal) * 100) : 0;
      bar.style.width = ratio.toFixed(1) + '%';
      bar.style.background = stage.color || PALETTE[idx % PALETTE.length];
      barWrap.append(bar);

      btn.append(head, val, sub, barWrap);
      wrap.append(btn);
    });

    container.replaceChildren(wrap);
  }

  const NYC_OVERVIEW_BOUNDS = [[40.495, -74.26], [40.92, -73.70]];
  let nycGeoCachePromise = null;
  const activeSatMaps = new Set();

  function loadNycGeoJson() {
    if (!nycGeoCachePromise) {
      nycGeoCachePromise = Promise.all([
        fetch('/assets/nyc_boroughs.geojson', { credentials: 'same-origin' }).then((r) => {
          if (!r.ok) throw new Error('Unable to load NYC boroughs GeoJSON');
          return r.json();
        }),
        fetch('/assets/nyc_taxi_zones.geojson', { credentials: 'same-origin' }).then((r) => {
          if (!r.ok) throw new Error('Unable to load NYC taxi zones GeoJSON');
          return r.json();
        }),
      ]).then(([boroughs, zones]) => ({ boroughs, zones }));
    }
    return nycGeoCachePromise;
  }

  function invalidateMaps() {
    for (const st of activeSatMaps) {
      if (st.map && st.container.isConnected) {
        st.map.invalidateSize(false);
        if (st.lastTargetBounds) {
          st.map.fitBounds(st.lastTargetBounds, {
            padding: [22, 22],
            maxZoom: st.lastMaxZoom || 12,
            animate: false,
          });
        }
      }
    }
  }

  function ensureSatMapState(container) {
    if (container._satMapState) return container._satMapState;
    const L = global.L;
    if (!L) {
      renderEmpty(container, 'Map library unavailable.');
      return null;
    }

    const wrap = el('div', undefined, 'nyc-map-wrap');
    const stage = el('div', undefined, 'nyc-map-stage');
    const mapDiv = el('div', undefined, 'nyc-sat-map');
    const badge = el('div', undefined, 'nyc-map-badge');
    const resetBtn = el('button', 'Reset view (All NYC)', 'nyc-map-reset-btn');
    resetBtn.type = 'button';
    resetBtn.hidden = true;
    const layerBtn = el('button', 'Map', 'nyc-map-layer-btn');
    layerBtn.type = 'button';
    layerBtn.title = 'Switch between Satellite Hybrid and Street Map';

    const readout = el('p', 'Satellite view — click any borough or zone to detect & filter.', 'chart-detail');
    stage.append(mapDiv, badge, resetBtn, layerBtn);
    wrap.append(stage, readout);
    container.replaceChildren(wrap);

    const map = L.map(mapDiv, {
      zoomControl: false,
      attributionControl: true,
      preferCanvas: false,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    map.fitBounds(NYC_OVERVIEW_BOUNDS, { padding: [10, 10], animate: false });

    const satImagery = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 18, attribution: 'Imagery © Esri' },
    );
    const satRoads = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 18, opacity: 0.92 },
    );
    const satLabels = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 18 },
    );
    const satelliteGroup = L.layerGroup([satImagery, satRoads, satLabels]).addTo(map);
    const streetLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 18, attribution: 'Map © Esri' },
    );

    const interactiveGroup = L.layerGroup().addTo(map);
    const highlightGroup = L.layerGroup().addTo(map);

    const st = {
      container,
      map,
      badge,
      resetBtn,
      layerBtn,
      readout,
      satelliteGroup,
      streetLayer,
      interactiveGroup,
      highlightGroup,
      mode: 'satellite',
      config: {},
      lastSelectionKey: null,
      lastTargetBounds: L.latLngBounds(NYC_OVERVIEW_BOUNDS),
      lastMaxZoom: 11,
      renderSeq: 0,
    };

    layerBtn.addEventListener('click', () => {
      if (st.mode === 'satellite') {
        map.removeLayer(satelliteGroup);
        streetLayer.addTo(map);
        st.mode = 'street';
        layerBtn.textContent = 'Satellite';
      } else {
        map.removeLayer(streetLayer);
        satelliteGroup.addTo(map);
        st.mode = 'satellite';
        layerBtn.textContent = 'Map';
      }
    });

    resetBtn.addEventListener('click', () => {
      if (st.config.onReset) st.config.onReset();
    });

    container._satMapState = st;
    activeSatMaps.add(st);
    return st;
  }

  function renderNycBoroughMap(container, config) {
    const st = ensureSatMapState(container);
    if (!st) return;
    st.config = config;
    const seq = ++st.renderSeq;

    const activeBorough = config.activeBorough || '';
    const activeZone = config.activeZone ? String(config.activeZone) : '';
    const includeEwr = Boolean(config.includeEwr);

    loadNycGeoJson().then(({ boroughs, zones }) => {
      if (seq !== st.renderSeq) return;
      const L = global.L;
      const { map, interactiveGroup, highlightGroup, badge, resetBtn, readout } = st;

      interactiveGroup.clearLayers();
      highlightGroup.clearLayers();

      const ewrFeature = zones.features.find((f) => Number(f.properties.location_id) === 1);
      const selectedZoneFeature = activeZone
        ? zones.features.find((f) => Number(f.properties.location_id) === Number(activeZone))
        : null;

      // 1. Base interactive regions (Boroughs + optional EWR, plus Zones inside selected borough)
      const baseFeatures = includeEwr && ewrFeature
        ? [...boroughs.features, ewrFeature]
        : boroughs.features;

      L.geoJSON(
        { type: 'FeatureCollection', features: baseFeatures },
        {
          style: (feature) => {
            const boro = feature.properties.borough;
            const isSelectedBoro = activeBorough && boro === activeBorough;
            return {
              color: '#ffffff',
              weight: isSelectedBoro ? 0.8 : 1.3,
              opacity: isSelectedBoro ? 0.3 : 0.65,
              fillColor: '#ffffff',
              fillOpacity: isSelectedBoro ? 0.01 : 0.04,
            };
          },
          onEachFeature: (feature, layer) => {
            const boro = feature.properties.borough;
            const label = boro === 'EWR' ? 'EWR (Newark Airport)' : boro;
            layer.bindTooltip(label, { sticky: true, className: 'nyc-map-tooltip' });
            layer.on('mouseover', () => {
              if (!activeBorough || boro !== activeBorough) {
                layer.setStyle({ weight: 2.5, opacity: 0.95, fillColor: '#1A73E8', fillOpacity: 0.16 });
              }
              readout.textContent = `${label} — click to detect region & filter.`;
            });
            layer.on('mouseout', () => {
              if (!activeBorough || boro !== activeBorough) {
                layer.setStyle({ weight: 1.3, opacity: 0.65, fillColor: '#ffffff', fillOpacity: 0.04 });
              }
            });
            layer.on('click', () => {
              if (st.config.onSelectBorough) st.config.onSelectBorough(boro);
            });
          },
        },
      ).addTo(interactiveGroup);

      // When a borough is selected, make its individual taxi zones clickable to drill down
      if (activeBorough) {
        const boroZones = zones.features.filter((f) => f.properties.borough === activeBorough);
        if (boroZones.length) {
          L.geoJSON(
            { type: 'FeatureCollection', features: boroZones },
            {
              style: (feature) => {
                const isSel = activeZone && Number(feature.properties.location_id) === Number(activeZone);
                return {
                  color: '#ffffff',
                  weight: isSel ? 0 : 0.9,
                  opacity: isSel ? 0 : 0.45,
                  fillColor: '#ffffff',
                  fillOpacity: 0.02,
                };
              },
              onEachFeature: (feature, layer) => {
                const { location_id: locId, zone_name: zName, borough: boro } = feature.properties;
                layer.bindTooltip(`${zName} (${boro})`, { sticky: true, className: 'nyc-map-tooltip' });
                layer.on('mouseover', () => {
                  layer.setStyle({ weight: 2, opacity: 0.9, fillColor: '#EA4335', fillOpacity: 0.14 });
                  readout.textContent = `${zName} (${boro}) — click to filter by this taxi zone.`;
                });
                layer.on('mouseout', () => {
                  layer.setStyle({ weight: 0.9, opacity: 0.45, fillColor: '#ffffff', fillOpacity: 0.02 });
                });
                layer.on('click', (ev) => {
                  L.DomEvent.stopPropagation(ev);
                  if (st.config.onSelectZone) st.config.onSelectZone(locId, boro);
                });
              },
            },
          ).addTo(interactiveGroup);
        }
      }

      // 2. Google Maps-style Detected Region Highlight (#FFFFFF halo casing + #EA4335 dashed border)
      let highlightFeatures = [];
      let badgeLabel = 'All NYC Regions';
      let maxZoom = 11;

      if (selectedZoneFeature) {
        highlightFeatures = [selectedZoneFeature];
        badgeLabel = `${selectedZoneFeature.properties.zone_name} · ${selectedZoneFeature.properties.borough}`;
        maxZoom = 14;
      } else if (activeBorough === 'EWR' && ewrFeature) {
        highlightFeatures = [ewrFeature];
        badgeLabel = 'EWR · Newark Airport';
        maxZoom = 13;
      } else if (activeBorough) {
        highlightFeatures = boroughs.features.filter((f) => f.properties.borough === activeBorough);
        badgeLabel = `${activeBorough} · Borough`;
        maxZoom = 12;
      }

      const selectionKey = `${activeBorough}|${activeZone}`;
      let targetBounds = L.latLngBounds(NYC_OVERVIEW_BOUNDS);

      if (highlightFeatures.length) {
        const fc = { type: 'FeatureCollection', features: highlightFeatures };
        const casing = L.geoJSON(fc, {
          interactive: false,
          style: {
            color: '#ffffff',
            weight: 5,
            opacity: 0.95,
            fillColor: '#ffffff',
            fillOpacity: 0.08,
            lineCap: 'round',
            lineJoin: 'round',
          },
        }).addTo(highlightGroup);

        L.geoJSON(fc, {
          interactive: false,
          style: {
            color: '#EA4335',
            weight: 2.6,
            opacity: 1,
            dashArray: '5 6',
            fill: false,
            lineCap: 'round',
            lineJoin: 'round',
          },
        }).addTo(highlightGroup);

        targetBounds = casing.getBounds();
      }

      st.lastTargetBounds = targetBounds;
      st.lastMaxZoom = maxZoom;
      badge.replaceChildren(el('span', '', 'nyc-map-dot' + (highlightFeatures.length ? ' active' : '')), document.createTextNode(badgeLabel));
      resetBtn.hidden = !highlightFeatures.length;
      readout.textContent = highlightFeatures.length
        ? `Detected boundary: ${badgeLabel} — click another region or Reset view.`
        : 'Satellite view — click any borough on the map to detect & filter.';

      if (st.lastSelectionKey !== selectionKey) {
        st.lastSelectionKey = selectionKey;
        map.invalidateSize(false);
        map.fitBounds(targetBounds, {
          padding: highlightFeatures.length ? [22, 22] : [10, 10],
          maxZoom,
          animate: true,
          duration: 0.45,
        });
      }
    }).catch((err) => {
      st.readout.textContent = err.message || 'Unable to load NYC boundary map.';
    });
  }

  function makeWeatherIconSvg(key) {
    const svg = svgEl('svg', { viewBox: '0 0 36 36', class: 'weather-icon-svg', 'aria-hidden': 'true' });
    if (key === 'clear_mild') {
      svg.append(svgEl('circle', { cx: 18, cy: 18, r: 7, fill: '#F59E0B' }));
      for (const [x1, y1, x2, y2] of [
        [18, 4, 18, 8], [18, 28, 18, 32], [4, 18, 8, 18], [28, 18, 32, 18],
        [8, 8, 11, 11], [25, 25, 28, 28], [28, 8, 25, 11], [11, 25, 8, 28],
      ]) {
        svg.append(svgEl('line', { x1, y1, x2, y2, stroke: '#F59E0B', 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
      }
    } else if (key === 'cold_dry') {
      svg.append(svgEl('circle', { cx: 13, cy: 13, r: 5, fill: '#38BDF8', opacity: '0.85' }));
      for (const [x1, y1, x2, y2] of [
        [23, 10, 23, 28], [15, 19, 31, 19], [17, 13, 29, 25], [29, 13, 17, 25],
      ]) {
        svg.append(svgEl('line', { x1, y1, x2, y2, stroke: '#0284C7', 'stroke-width': 2, 'stroke-linecap': 'round' }));
      }
    } else if (key === 'light_rain') {
      svg.append(svgEl('path', {
        d: 'M10 22h17a5 5 0 0 0 .5-9.98A7 7 0 0 0 13.7 10.6 5.5 5.5 0 0 0 10 22z',
        fill: '#93C5FD',
        stroke: '#2563EB',
        'stroke-width': 1.5,
      }));
      for (const [x, y] of [[13, 25], [19, 27], [24, 25]]) {
        svg.append(svgEl('line', { x1: x, y1: y, x2: x - 1.5, y2: y + 4.5, stroke: '#2563EB', 'stroke-width': 2, 'stroke-linecap': 'round' }));
      }
    } else if (key === 'heavy_rain') {
      svg.append(svgEl('path', {
        d: 'M10 21h17a5 5 0 0 0 .5-9.98A7 7 0 0 0 13.7 9.6 5.5 5.5 0 0 0 10 21z',
        fill: '#475569',
        stroke: '#1E3A8A',
        'stroke-width': 1.5,
      }));
      for (const [x, y] of [[11, 24], [16, 24], [21, 24], [26, 24]]) {
        svg.append(svgEl('line', { x1: x, y1: y, x2: x - 2.5, y2: y + 6.5, stroke: '#1E40AF', 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
      }
    } else {
      svg.append(svgEl('path', {
        d: 'M10 21h17a5 5 0 0 0 .5-9.98A7 7 0 0 0 13.7 9.6 5.5 5.5 0 0 0 10 21z',
        fill: '#CCFBF1',
        stroke: '#0F766E',
        'stroke-width': 1.5,
      }));
      for (const [cx, cy] of [[13, 26], [19, 28], [25, 26]]) {
        svg.append(svgEl('circle', { cx, cy, r: 2, fill: '#0F766E' }));
      }
    }
    return svg;
  }

  function renderWeatherConditionCards(container, config) {
    const items = config.items || [];
    if (!items.length) {
      renderEmpty(container, config.emptyMessage || 'No weather data for this range.');
      return;
    }
    const grid = el('div', undefined, 'weather-cards-grid');
    for (const item of items) {
      const card = el('div', undefined, 'weather-card weather-kind-' + item.key);
      const top = el('div', undefined, 'weather-card-top');
      const iconBox = el('div', undefined, 'weather-card-icon');
      iconBox.append(makeWeatherIconSvg(item.key));

      const headText = el('div', undefined, 'weather-card-title-wrap');
      headText.append(
        el('strong', item.label, 'weather-card-title'),
        el('span', item.criteria, 'weather-card-criteria'),
      );
      top.append(iconBox, headText);

      const primary = el('div', item.primaryValue, 'weather-card-primary');
      const secondary = el('div', item.secondaryValue, 'weather-card-secondary');
      const foot = el('div', undefined, 'weather-card-foot');
      foot.append(el('span', item.hoursLabel, 'weather-card-hours'));

      if (item.deltaText) {
        const delta = el('span', item.deltaText, 'weather-delta ' + (item.deltaTone || 'neutral'));
        foot.append(delta);
      }

      card.append(top, primary, secondary, foot);
      grid.append(card);
    }
    container.replaceChildren(grid);
  }

  function renderMetricTable(container, config) {
    const rows = config.rows || [];
    const columns = config.columns || [];
    if (!rows.length) {
      renderEmpty(container, config.emptyMessage || 'No summary rows available.');
      return;
    }
    const scroller = el('div', undefined, 'table-scroll');
    const table = el('table', undefined, 'metric-table');
    const theadRow = table.createTHead().insertRow();
    for (const col of columns) {
      const th = el('th', col.label, col.align === 'right' ? 'num' : undefined);
      th.scope = 'col';
      theadRow.append(th);
    }
    const tbody = table.createTBody();
    rows.forEach((row, idx) => {
      const tr = tbody.insertRow();
      if (config.onRowClick) {
        tr.classList.add('clickable-row');
        if (row._active) tr.classList.add('active-row');
        tr.addEventListener('click', () => config.onRowClick(row, idx));
      }
      for (const col of columns) {
        const td = tr.insertCell();
        if (col.align === 'right') td.className = 'num';
        const content = col.render ? col.render(row, idx) : row[col.key];
        if (content instanceof Node) td.append(content);
        else td.textContent = content === null || content === undefined ? '—' : String(content);
      }
    });
    scroller.append(table);
    container.replaceChildren(scroller);
  }

  global.TaxiCharts = {
    PALETTE,
    renderColumnChart,
    renderStackedColumnChart,
    renderGroupedBarChart,
    renderHorizontalBarChart,
    renderDonutChart,
    renderHeatmap,
    renderMedallionFunnel,
    renderNycBoroughMap,
    invalidateMaps,
    renderWeatherConditionCards,
    renderMetricTable,
    makeWeatherIconSvg,
  };
})(window);

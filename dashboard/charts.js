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
      const swatch = el('i', undefined, 'legend-swatch');
      swatch.style.background = item.color || PALETTE[idx % PALETTE.length];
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

    const plot = el('div', undefined, 'col-chart-plot');
    plot.style.setProperty('--bar-count', String(items.length));

    const hasSecondary = items.some((item) => item.secondaryValue !== undefined && item.secondaryValue !== null);
    let overlaySvg = null;
    if (hasSecondary) {
      overlaySvg = svgEl('svg', {
        class: 'col-chart-overlay',
        viewBox: '0 0 1000 180',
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
        const y = 170 - (Number(item.secondaryValue || 0) / maxSec) * 150;
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
    });

    if (overlaySvg && points.length > 1) {
      overlaySvg.append(svgEl('polyline', {
        fill: 'none',
        stroke: '#056B61',
        'stroke-width': '3',
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        points: points.join(' '),
      }));
      for (const pt of points) {
        const [cx, cy] = pt.split(',');
        overlaySvg.append(svgEl('circle', {
          cx,
          cy,
          r: '4.5',
          fill: '#056B61',
          stroke: '#ffffff',
          'stroke-width': '1.5',
        }));
      }
      plot.append(overlaySvg);
    }

    frame.append(yAxis, plot);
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

    const wrap = el('div', undefined, 'viz-wrap');
    wrap.append(makeLegend(series));

    const readout = el('p', config.defaultPrompt || 'Select a bar to inspect segment totals.', 'chart-detail');
    const scroller = el('div', undefined, 'chart-scroll');
    const frame = el('div', undefined, 'col-chart-frame');

    const yAxis = el('div', undefined, 'col-y-axis');
    for (const frac of [1, 0.75, 0.5, 0.25, 0]) {
      yAxis.append(el('span', formatValue(maxTotal * frac)));
    }

    const plot = el('div', undefined, 'col-chart-plot');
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
    });

    frame.append(yAxis, plot);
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
    grid.style.gridTemplateColumns = `68px repeat(${cols.length}, minmax(22px, 1fr))`;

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

  global.TaxiCharts = {
    PALETTE,
    renderColumnChart,
    renderStackedColumnChart,
    renderGroupedBarChart,
    renderHorizontalBarChart,
    renderDonutChart,
    renderHeatmap,
    renderMedallionFunnel,
  };
})(window);

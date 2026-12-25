import { LIMITS, zoneLabel } from './model.js';

const DAY_IN_SECONDS = 86400;
const number = new Intl.NumberFormat('en', { maximumSignificantDigits: 3 });
const integer = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

function format(value) {
  if (!Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.001) return value.toExponential(2);
  return number.format(value);
}

function formatCount(value) {
  return value >= 100 ? integer.format(value) : format(value);
}

function countError(error, count) {
  if (!error) return '';
  if (count >= 1 && error < 0.01) return ' (error < 0.01)';
  return ' ± ' + format(error);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function metric(label) {
  const card = element('div', 'exp-metric');
  const value = element('strong', 'exp-value');
  const unit = element('span', 'exp-metric-unit');
  card.append(element('span', 'exp-metric-label', label), value, unit);
  return { card, value, unit };
}

function field(labelText, unitText, config, update, group) {
  const label = element('label', 'exp-field');
  const title = element('span', 'exp-field-label', labelText);
  const line = element('span', 'exp-input-line');
  const input = element('input', 'exp-input');
  input.type = 'number';
  input.required = true;
  input.min = String(config.min);
  input.max = String(config.max);
  input.step = 'any';
  const feedback = element('span', 'exp-error');
  feedback.id = 'error-' + labelText.toLowerCase().replaceAll(' ', '-');
  input.setAttribute('aria-describedby', feedback.id);
  input.setAttribute('aria-label', labelText + ' (' + unitText + ')');
  feedback.setAttribute('role', 'alert');
  const check = () => {
    input.setCustomValidity(config.positive && input.valueAsNumber <= 0 ? 'Enter a duration greater than zero.' : '');
    input.setAttribute('aria-invalid', String(!input.validity.valid));
    const message = input.validity.valid ? '' : input.validationMessage;
    if (feedback.textContent !== message) feedback.textContent = message;
  };
  input.addEventListener('input', check);
  // A duration and its presets form one edit. Tab can move between them
  // without applying the typed value before a preset is activated.
  const control = group ?? input;
  control.addEventListener('focusout', event => {
    if (control.contains(event.relatedTarget) || !input.hasAttribute('data-pending')) return;
    check();
    if (!input.validity.valid) return;
    delete input.dataset.pending;
    update(input.valueAsNumber);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') input.blur();
  });
  line.append(input, element('span', 'exp-unit', unitText));
  label.append(title, line, feedback);
  return { label, input };
}

function setValue(input, value) {
  if (input.hasAttribute('data-pending')) return;
  if (input.valueAsNumber !== value) input.value = String(value);
  input.setCustomValidity('');
  input.removeAttribute('aria-invalid');
  input.closest('label').querySelector('.exp-error').textContent = '';
}

export function createExposure(host, { onSettings, onInspectPair, onPending, onConfigurePair }) {
  const section = element('section', 'exp-workspace');
  const inputs = element('section', 'exp-settings');
  inputs.append(element('h2', 'exp-settings-heading', 'Exposure parameters'));
  const durationBlock = element('div', 'exp-duration');
  const durationField = field('Exposure time', 'days', { min: 0, max: 36525, positive: true },
    days => onSettings({ days }), durationBlock);
  const presets = element('div', 'exp-presets');
  presets.setAttribute('role', 'group');
  presets.setAttribute('aria-label', 'Exposure duration presets');
  const presetButtons = [[1, '1 day'], [14, '2 weeks'], [30, '30 days']].map(([days, text]) => {
    const button = element('button', 'exp-preset', text);
    button.type = 'button';
    button.addEventListener('click', () => {
      delete durationField.input.dataset.pending;
      onSettings({ days });
    });
    presets.append(button);
    return { button, days };
  });
  durationBlock.append(durationField.label, presets);
  const intensityField = field('Vertical muon intensity', 'm⁻² s⁻¹ sr⁻¹', { min: 0, max: 100000 }, intensity => onSettings({ intensity }));
  const efficiencyField = field('Efficiency per panel', '%', { min: 0, max: 100 }, percent => onSettings({ efficiency: percent / 100 }));
  const transmissionField = field('Site transmission', '%', { min: 0, max: 100 }, percent => onSettings({ transmission: percent / 100 }));
  inputs.append(durationBlock, intensityField.label, efficiencyField.label, transmissionField.label);

  const tiles = element('section', 'exp-metrics');
  tiles.setAttribute('aria-label', 'Forecast results');
  const expected = metric('Expected pair coincidences');
  const inRoi = metric('Through any region of interest (ROI)');
  const rate = metric('Summed pair rate');
  tiles.append(expected.card, inRoi.card, rate.card);

  const noPair = element('section', 'exp-block exp-no-pair');
  noPair.hidden = true;
  const configure = element('button');
  configure.type = 'button';
  configure.hidden = !onConfigurePair;
  noPair.append(
    element('h2', '', 'No valid pair'),
    element('p', 'exp-note', 'To estimate coincidences, place a lower detector below an upper detector in Layout.'),
    configure
  );

  const results = element('div', 'exp-results');
  const breakdown = element('section', 'exp-block');
  const pairHeading = element('h2', '', 'Detector pairs');
  const pairSummary = element('p', 'exp-note');
  const tableArea = element('div', 'exp-table-wrap');
  breakdown.append(pairHeading, pairSummary, tableArea);
  const through = element('section', 'exp-block');
  const throughHeading = element('h2', '', 'Counts through each ROI');
  const chartNote = element('p', 'exp-note', 'Bars show the fraction of pair coincidences crossing each region of interest (ROI). Overlapping ROIs can include the same coincidence. ± indicates estimated numerical integration error.');
  const chart = element('div', 'exp-chart');
  through.append(throughHeading, chartNote, chart);
  results.append(breakdown, through);

  const method = element('details', 'exp-method');
  const summary = element('summary', '', 'How the estimate is calculated');
  const description = element('div', 'exp-method-body');
  description.append(
    element('p', '', 'The starting intensity of 70 m⁻² s⁻¹ sr⁻¹ is an illustrative sea-level reference for vertical muons above about 1 GeV/c. The planner uses a cos²θ angular distribution. Adjust the normalization for your site.'),
    element('p', '', 'The layout represents each tracker arm by a horizontal effective plane. For each pair, the geometric integral accounts for both panel areas, their projected areas along the ray, and their separation. Independent panel efficiencies multiply. Exposure in seconds times the pair rate gives its expected count.'),
    element('p', '', 'Straight rays crossing both panels contribute to a pair. A ray contributes to the combined ROI count once per pair if its segment intersects any ROI. One muon can trigger several pairs, so summed counts describe coincidences.'),
    element('p', '', 'Site transmission is the fraction of incident muons assumed to reach the detector layout. Enter a measured or assumed fraction for the site. This single factor scales each pair and ROI rate once, uniformly across directions and energies. The default 100% represents open sky.'),
    element('p', '', 'The planner compares successive integration results for each detector pair. An estimated numerical error above 1% leaves the pair and its total unresolved. The individual error estimates add for the total. Regions covering the full ray bundle inherit the pair error. Partial regions use adaptive sampling. Insufficient sampling means the ROI has too few reliable samples.'),
    element('p', '', 'Numerical errors exclude uncertainty in the site and detector parameters. This estimate omits material transport, scattering, dead time and reconstruction cuts. Fractional counts describe expectations over repeated deployments.')
  );
  const reference = element('a', '', 'Particle Data Group · Cosmic Rays, §30.3.1');
  reference.href = 'https://pdg.lbl.gov/2022/reviews/rpp2022-rev-cosmic-rays.pdf';
  description.append(reference);
  method.append(summary, description);
  const assumptions = element('div', 'exp-assumptions');
  assumptions.setAttribute('role', 'status');
  const discard = element('button', 'exp-preset', 'Restore applied values');
  discard.type = 'button';
  discard.setAttribute('aria-keyshortcuts', 'Escape');
  discard.hidden = true;
  inputs.append(discard);
  function pendingField() {
    return inputs.querySelector('[data-pending]');
  }
  function reset() {
    for (const input of inputs.querySelectorAll('[data-pending]')) delete input.dataset.pending;
    discard.hidden = true;
  }
  function restore() {
    const field = pendingField();
    reset();
    onPending(true);
    field?.focus();
  }
  // Keep the draft focused until click, including on browsers where tapping
  // a button blurs an input without giving the button focus.
  inputs.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (event.target === discard || (presets.contains(event.target) && durationBlock.contains(document.activeElement))) {
      event.preventDefault();
    }
  });
  discard.addEventListener('click', restore);
  inputs.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !pendingField()) return;
    event.preventDefault();
    restore();
  });
  function updatePresets() {
    const input = durationField.input;
    const days = input.hasAttribute('data-pending') ? null : input.valueAsNumber;
    for (const option of presetButtons) option.button.setAttribute('aria-pressed', String(option.days === days));
  }
  function pause() {
    tiles.hidden = results.hidden = true;
    // The field announces its own error. Keep the forecast status quiet until valid.
    assumptions.textContent = inputs.querySelector(':invalid') ? '' : 'Press Enter to recalculate or Escape to restore applied values.';
    discard.hidden = false;
  }
  inputs.addEventListener('input', event => {
    event.target.dataset.pending = '';
    updatePresets();
    pause();
    onPending(false);
  });
  section.append(noPair, inputs, assumptions, tiles, results, method);
  host.replaceChildren(section);

  function render(plan, result) {
    const { days, intensity, efficiency, transmission = 1 } = plan.settings;
    const hasPairs = result.pairs.length > 0;
    noPair.hidden = hasPairs;
    tiles.hidden = results.hidden = !hasPairs;
    tableArea.replaceChildren();
    chart.replaceChildren();
    if (!hasPairs) {
      const missingRole = plan.panels.length < LIMITS.panels
        ? ['upper', 'lower'].find(role => !plan.panels.some(panel => panel.role === role))
        : undefined;
      configure.textContent = missingRole ? 'Add ' + missingRole + ' detector' : 'Edit detector in Layout';
      configure.onclick = () => onConfigurePair(missingRole);
      assumptions.textContent = '';
      pairSummary.textContent = '';
      for (const tile of [expected, inRoi, rate]) {
        tile.value.textContent = tile.unit.textContent = '';
      }
    }
    setValue(durationField.input, days);
    setValue(intensityField.input, intensity);
    setValue(efficiencyField.input, Number((efficiency * 100).toPrecision(12)));
    setValue(transmissionField.input, Number((transmission * 100).toPrecision(12)));
    updatePresets();

    if (pendingField()) {
      pause();
      return;
    }
    discard.hidden = true;
    if (!hasPairs) return;
    const site = transmission === 1 ? 'Open sky (100% transmission)' : format(100 * transmission) + '% site transmission';
    assumptions.textContent = 'Geometric estimate · ' + site + ' · ' + format(100 * efficiency)
      + '% efficiency per panel. Material labels do not set transmission.';
    const seconds = days * DAY_IN_SECONDS;
    const duration = days === 1 ? '1 day' : format(days) + ' days';
    const rois = plan.zones.filter(zone => zone.kind === 'roi');
    const panelNames = new Map(plan.panels.map(panel => [panel.id,
      panel.controlUnitId ? `${panel.name} · Control unit ${panel.controlUnitId}` : panel.name]));
    const unresolved = result.summedHz === null;
    expected.value.textContent = unresolved ? '—' : formatCount(result.summedHz * seconds);
    expected.unit.textContent = unresolved ? 'Estimate unresolved' : 'over ' + duration;
    inRoi.value.textContent = rois.length && result.summedRoiHz !== null ? formatCount(result.summedRoiHz * seconds) : '—';
    inRoi.unit.textContent = rois.length ? 'over ' + duration : 'Add an ROI';
    if (result.summedRoiHz === null) inRoi.unit.textContent = unresolved ? 'Estimate unresolved' : 'Insufficient sampling';
    rate.value.textContent = format(result.summedHz);
    rate.unit.textContent = unresolved ? 'Estimate unresolved' : 'coincidences per second';

    pairSummary.textContent = result.pairs.length + (result.pairs.length === 1 ? ' pair.' : ' pairs. One muon can trigger multiple pairs.') + ' Counts cover ' + duration + '.';
    if (unresolved) {
      pairSummary.textContent += ' At least one pair could not meet the 1% numerical tolerance. Check its separation and offset.';
    } else {
      const error = result.pairs.reduce((sum, pair) => sum + pair.errorHz, 0) * seconds;
      if (error > 0) {
        const amount = error < 0.01 ? '< 0.01' : '≈ ' + format(error);
        pairSummary.textContent += ' Estimated numerical error ' + amount + ' counts in total.';
      }
    }
    const table = element('table', 'exp-pairs');
    const caption = element('caption', 'exp-sr-only', 'Coincidence estimates by detector pair');
    const head = table.createTHead().insertRow();
    for (const text of ['Upper / lower', 'Rate (Hz)', 'Expected', 'Any ROI']) {
      const th = element('th', '', text);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const pair of result.pairs) {
      const row = body.insertRow();
      const pairName = element('th', 'exp-pair-name');
      pairName.scope = 'row';
      pairName.append(
        element('span', '', panelNames.get(pair.upperId) || pair.upperId),
        element('span', 'exp-pair-lower', panelNames.get(pair.lowerId) || pair.lowerId)
      );
      if (onInspectPair) {
        const inspect = element('button', 'exp-inspect', 'Inspect events');
        inspect.type = 'button';
        inspect.setAttribute('aria-label', 'Inspect events for '+panelNames.get(pair.upperId)+' and '+panelNames.get(pair.lowerId));
        inspect.onclick = () => onInspectPair(pair.upperId,pair.lowerId);
        pairName.append(inspect);
      }
      row.append(pairName);
      row.append(element('td', '', format(pair.hz)));
      const count = element('td', '', pair.hz === null ? 'Unresolved' : formatCount(pair.hz * seconds));
      if (result.pairs.length > 1 && pair.errorHz > 0) {
        const error = countError(pair.errorHz * seconds, pair.hz * seconds);
        count.append(element('br'), element('small', 'exp-share', error));
      }
      const roiCount = pair.roiHz === null ? 'Unresolved' : formatCount(pair.roiHz * seconds);
      row.append(count, element('td', '', rois.length ? roiCount : '—'));
    }
    table.prepend(caption);
    tableArea.append(table);

    chartNote.hidden = rois.length === 0;
    if (!rois.length) {
      chart.append(element('p', 'exp-empty', 'Add an ROI in Layout to forecast counts through it.'));
    }
    for (const roi of rois) {
      const bar = element('div', 'exp-roi');
      const top = element('div', 'exp-roi-title');
      top.append(element('strong', '', zoneLabel(plan.zones, roi)));
      if (result.pairs.some(pair => pair.roiRates[roi.id] === null)) {
        top.append(element('span', 'exp-roi-count', unresolved ? 'Estimate unresolved' : 'Insufficient sampling'));
        bar.append(top);
        chart.append(bar);
        continue;
      }
      const hz = result.pairs.reduce((sum, pair) => sum + pair.roiRates[roi.id], 0);
      const error = result.pairs.reduce((sum, pair) => sum + pair.roiErrorsHz[roi.id], 0);
      const share = result.summedHz > 0 ? hz / result.summedHz : 0;
      const uncertainty = countError(error * seconds, hz * seconds);
      top.append(element('span', 'exp-roi-count', formatCount(hz * seconds) + uncertainty + ' counts'));
      if (unresolved) {
        bar.append(top, element('span', 'exp-share', 'Share unavailable until all pair rates are resolved'));
        chart.append(bar);
        continue;
      }
      const track = element('div', 'exp-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = element('div', 'exp-fill');
      fill.style.width = String(Math.min(100, Math.max(0, share * 100))) + '%';
      track.append(fill);
      const fraction = result.summedHz > 0 ? format(100 * share) + '% of pair coincidences' : 'No pair coincidences predicted';
      bar.append(top, track, element('span', 'exp-share', fraction));
      chart.append(bar);
    }
  }
  return { render, reset, pendingField };
}

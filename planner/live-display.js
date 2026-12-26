// The instrument simulates in its slab-centred frame. The survey stores millimetres
// in world coordinates, including translated detector deployments.
export function inSurveyFrame(event, origin) {
  const point = p => p.map((v,i) => v + origin[i]);
  return {...event, truth:event.truth.map(point), hits:event.hits.map(point),
    fits:event.fits.map(segment => segment.map(point)), poca:event.poca && point(event.poca)};
}

function setupKey({pair,inspection}) {
  return JSON.stringify([pair.upperId,pair.lowerId,inspection.origin,inspection.parameters]);
}

export function runCounts({tracks,trials,points}) {
  const count = (value, label) => value.toLocaleString('en-US') + ' ' + label + (value === 1 ? '' : 's');
  return count(tracks,'track') + ', ' + count(trials,'trial') + ' and ' + count(points,'image point');
}

export function createLiveDisplay({host, status, applyButton, onEvent, onApply, onPending, onError, describe, onFocusROI, onChanges, beforeApply}) {
  let current = null;
  let active = false;
  let notified = false;

  function send(type, fields = {}) {
    current?.frame.contentWindow?.postMessage({type,...fields},location.origin);
  }
  function updateControls() {
    const dirty = Boolean(current?.dirty);
    applyButton.hidden = !dirty;
    applyButton.disabled = !current?.ready || Boolean(current.applyStage);
    status.textContent = current?.error || (current && !current.ready ? 'Loading instrument…' : '');
    if (dirty) onChanges?.();
    refreshRegionAction();
    if (dirty !== notified) {
      notified = dirty;
      onPending?.(dirty);
    }
  }
  function refreshDirty(fallback) {
    // Read through the same-origin frame before a queued change message can
    // be overtaken by navigation, or overwrite a more recent edit.
    if (!current || current.applyStage) return;
    const dirty = current.frame.readSurveyPending?.() ?? fallback;
    if (dirty === current.dirty) return;
    current.dirty = dirty;
    current.error = '';
    updateControls();
  }
  function pending() {
    refreshDirty(current?.dirty);
    return Boolean(current?.dirty);
  }
  function discard() {
    current?.frame.remove();
    current = null;
    active = false;
    updateControls();
  }
  function discardEdits() {
    if (!current || current.applyStage || !pending()) return false;
    current.frame.discardSurveyEdits();
    refreshDirty(false);
    return true;
  }
  // Keep overlay navigation only for the run that owns these counters. A
  // temporary geometric preview must never advance the fibre generator.
  function navigation(pair, inspection) {
    if (current && inspection?.supported && current.key === setupKey({pair,inspection})) {
      return current.navigation;
    }
  }
  function show(context) {
    // A synchronous survey redraw can occur inside onApply. Rekey only once
    // that call succeeds, whether or not the instrument is currently visible.
    if (current?.applyStage === 'saving') return true;
    const key = setupKey(context);
    const edited = pending();
    if (current?.key !== key) {
      if (edited) return false;
      const totals = current?.frame.readRunTotals?.();
      if (totals?.trials && !window.confirm(
        'Start a run for the new detector setup? This clears the current event history, ' +
        runCounts(totals) + '. Cancel to keep the run and view the survey overlay.')) return false;
      discard();
      const frame = document.createElement('iframe');
      frame.id = 'live-frame';
      frame.title = 'SciFi-MST Live detector, event controls and reconstruction';
      const url = new URL('../instrument.html',location.href);
      url.search = new URLSearchParams({embedded:'1',primary:'1',seed:context.seed,
        upperId:context.pair.upperId,lowerId:context.pair.lowerId,
        parameters:JSON.stringify(context.inspection.parameters)}).toString();
      current = {frame,key,navigation:{},pair:context.pair,origin:context.inspection.origin,ready:false,
        dirty:false,applyStage:null,error:'',seed:context.seed,tries:context.event?.tries};
      if (Number.isInteger(context.event?.tries)) url.searchParams.set('tries',context.event.tries);
      if (Number.isInteger(context.resumeSeed)) url.searchParams.set('resumeSeed',context.resumeSeed);
      active = true;
      frame.src = url.href;
      host.append(frame);
      updateControls();
    } else if (!active) {
      active = true;
      const tries = context.event?.tries;
      if (!edited && (!context.event || context.seed !== current.seed || tries !== current.tries)) {
        current.accepted = null;
        current.seek = {seed:context.seed,tries};
        if (current.ready) send('scifi:live-seek',current.seek);
        current.seed = context.seed;
        current.tries = tries;
      }
      // A survey operator may have browsed back to an older event. Resume
      // generation after the latest sample, independent of the displayed fit.
      const activation = {active:true};
      if (!edited && Number.isInteger(context.resumeSeed)) activation.resumeSeed = context.resumeSeed;
      send('scifi:live-active',activation);
    }
    refreshRegionAction();
    return true;
  }
  function refreshRegionAction() {
    if (!current?.ready || !onFocusROI) return;
    const button = current.frame.contentDocument?.getElementById('survey-roi');
    if (!button) return;
    const frame = current.frame.readSurveySelection?.();
    const context = !current.dirty && frame && describe();
    const matching = context?.event?.seed === frame?.seed && context?.event?.tries === frame?.tries;
    const label = matching && context?.roiAction;
    button.hidden = !label;
    if (label) button.textContent = label;
  }
  function acceptVisibleEvent(event) {
    if (pending() || !event || !Number.isInteger(event.seed)) return;
    if (current.seek && (event.seed !== current.seek.seed ||
        (current.seek.tries !== undefined && event.tries !== current.seek.tries))) return;
    current.seek = null;
    if (current.accepted?.seed === event.seed && current.accepted.tries === event.tries) return;
    current.seed = event.seed;
    current.tries = event.tries;
    current.accepted = {seed:event.seed,tries:event.tries};
    onEvent(inSurveyFrame(event,current.origin),current.pair);
    refreshRegionAction();
  }
  function hide() {
    if (!active) return;
    // A user can switch views while the last instrument postMessage is queued.
    // Take the visible selection before activating the survey's own controls.
    acceptVisibleEvent(current.frame.readSurveySelection?.());
    active = false;
    send('scifi:live-active',{active:false});
  }

  applyButton.addEventListener('click',() => {
    if (!current?.ready || current.applyStage || !pending()) return;
    if (beforeApply && !beforeApply()) return;
    current.applyStage = 'requesting';
    current.error = '';
    updateControls();
    send('scifi:request-setup');
  });
  window.addEventListener('message',e => {
    if (!current || e.source !== current.frame.contentWindow || e.origin !== location.origin) return;
    const data = e.data;
    if (data?.type === 'scifi:instrument-ready') {
      current.ready = true;
      if (current.seek) send('scifi:live-seek',current.seek);
      send('scifi:live-active',{active});
      updateControls();
    } else if (data?.type === 'scifi:live-dirty') {
      if (current.applyStage === 'committed' && (data.applied ?? !data.dirty)) {
        current.applyStage = null;
      }
      refreshDirty(Boolean(data.dirty));
      updateControls();
    } else if (data?.type === 'scifi:focus-roi' && active && !pending()) {
      const visible = current.frame.readSurveySelection?.();
      if (!visible || visible.seed !== data.seed || visible.tries !== data.tries) return;
      acceptVisibleEvent(visible);
      const context = describe();
      if (context.roiAction && context.event?.seed === data.seed && context.event.tries === data.tries) onFocusROI?.();
    } else if (data?.type === 'scifi:live-event' && active && !data.changed) {
      acceptVisibleEvent(data.event);
    } else if (data?.type === 'scifi:apply-setup' && current.applyStage === 'requesting') {
      const entry = current;
      try {
        if (data.error) throw Error(data.error);
        const context = describe();
        if (!context?.inspection.supported || setupKey(context) !== entry.key) {
          throw Error('The selected survey geometry changed. Reopen the instrument for this pair.');
        }
        entry.applyStage = 'saving';
        onApply(entry.pair,entry.origin,data.setup);
        if (current !== entry) return;
        const next = describe();
        if (next?.inspection.supported) {
          Object.assign(entry,{key:setupKey(next),navigation:{},pair:next.pair,origin:next.inspection.origin,
            accepted:null,seek:null,seed:null,tries:null});
        }
        entry.applyStage = 'committed';
        send('scifi:live-applied');
      } catch (error) {
        entry.applyStage = null;
        entry.error = error.message;
        onError?.(entry.error);
      }
      updateControls();
    }
  });
  return {show,hide,pending,discard,discardEdits,navigation};
}

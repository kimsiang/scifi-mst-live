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

export function createLiveDisplay({host, status, applyButton, onEvent, onApply, describe}) {
  let current = null;
  let active = false;

  function send(type, fields = {}) {
    current?.frame.contentWindow?.postMessage({type,...fields},location.origin);
  }
  function updateControls() {
    applyButton.hidden = !current?.dirty;
    applyButton.disabled = !current?.ready || current.applying;
    status.textContent = current?.error || (current && !current.ready ? 'Loading instrument…'
      : current?.dirty ? 'Instrument settings differ from the survey.' : '');
  }
  function discard() {
    current?.frame.remove();
    current = null;
    active = false;
    updateControls();
  }
  function show(context) {
    const key = setupKey(context);
    if (current?.confirming) {
      // Applying the settings already on screen makes this iframe authoritative
      // for the new survey geometry. Keep its camera and reconstructed volume.
      Object.assign(current,{key,pair:context.pair,origin:context.inspection.origin,accepted:null});
      return;
    }
    if (current?.key !== key) {
      discard();
      const frame = document.createElement('iframe');
      frame.id = 'live-frame';
      frame.title = 'SciFi-MST Live detector, event controls and reconstruction';
      const url = new URL('../instrument.html',location.href);
      url.search = new URLSearchParams({embedded:'1',primary:'1',seed:context.seed,
        parameters:JSON.stringify(context.inspection.parameters)}).toString();
      current = {frame,key,pair:context.pair,origin:context.inspection.origin,ready:false,
        dirty:false,applying:false,error:'',seed:context.seed,tries:context.event?.tries};
      if (Number.isInteger(context.event?.tries)) url.searchParams.set('tries',context.event.tries);
      active = true;
      frame.src = url.href;
      host.append(frame);
      updateControls();
    } else if (!active) {
      active = true;
      const tries = context.event?.tries;
      if (!current.dirty && (!context.event || context.seed !== current.seed || tries !== current.tries)) {
        current.accepted = null;
        current.seek = {seed:context.seed,tries};
        if (current.ready) send('scifi:live-seek',current.seek);
        current.seed = context.seed;
        current.tries = tries;
      }
      send('scifi:live-active',{active:true});
    }
  }
  function acceptVisibleEvent(event) {
    if (!event || !Number.isInteger(event.seed) || current.dirty) return;
    if (current.seek && event.seed !== current.seek.seed) return;
    current.seek = null;
    if (current.accepted?.seed === event.seed && current.accepted.tries === event.tries) return;
    current.seed = event.seed;
    current.tries = event.tries;
    current.accepted = {seed:event.seed,tries:event.tries};
    onEvent(inSurveyFrame(event,current.origin),current.pair);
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
    if (!active || !current?.ready || !current.dirty || current.applying) return;
    current.applying = true;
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
      current.dirty = Boolean(data.dirty);
      current.error = '';
      updateControls();
    } else if (data?.type === 'scifi:live-event' && active && !data.changed) {
      acceptVisibleEvent(data.event);
    } else if (data?.type === 'scifi:apply-setup' && current.applying) {
      const entry = current;
      try {
        const context = describe();
        if (!active || !context?.inspection.supported || setupKey(context) !== entry.key) {
          throw Error('The selected survey geometry changed. Reopen the instrument for this pair.');
        }
        entry.confirming = true;
        onApply(entry.pair,entry.origin,data.setup);
        if (current === entry) send('scifi:live-applied');
      } catch (error) {
        entry.error = error.message;
      } finally {
        entry.confirming = false;
        entry.applying = false;
        updateControls();
      }
    }
  });
  return {show,hide,discard};
}

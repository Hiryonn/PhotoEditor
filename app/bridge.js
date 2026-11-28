/* Pont entre l'interface et PhotoEditor.exe (serveur local).
 * Fournit window.api : dialogues Windows natifs pour ouvrir / enregistrer. */
(function () {
  'use strict';
  if (window.api) return;
  const token = new URLSearchParams(location.search).get('t');
  if (!token || !location.protocol.startsWith('http')) return; // ouvert directement : mode navigateur

  const call = async (name, body) => {
    const r = await fetch('/api/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PF-Token': token },
      body: JSON.stringify(body || {})
    });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  };

  // Battement de cœur : le .exe se ferme tout seul quand la fenêtre est fermée
  const ping = () => call('ping').catch(() => {});
  ping(); setInterval(ping, 5000);
  window.addEventListener('pagehide', () => navigator.sendBeacon('/api/bye?t=' + token, ''));

  window.api = {
    web: true,
    openFile: opts => call('open', opts).catch(e => { alertErr(e); return []; }),
    readFile: p => call('read', { path: p }),
    saveFile: opts => call('save', opts).then(r => r.path || null).catch(e => { alertErr(e); return null; }),
    setTitle: () => {},
    pickFolder: title => call('pickFolder', { title }).then(r => r.path || null).catch(e => { alertErr(e); return null; }),
    listImages: (dir, recursive) => call('list', { dir, recursive }),
    dataGet: name => call('dataGet', { name }).then(r => r.content || null),
    dataSet: (name, content) => call('dataSet', { name, content }),
    confirmClose: () => { window.__pfClosing = true; window.close(); },
    onOpenPath: cb => {
      call('args').then(list => list.forEach(p => cb(p))).catch(() => {});
    },
    onCloseRequest: () => {
      window.addEventListener('beforeunload', e => {
        if (!window.__pfClosing && window.__pfDirty && window.__pfDirty()) { e.preventDefault(); e.returnValue = ''; }
      });
    }
  };
  function alertErr(e) { console.error(e); setTimeout(() => alert('Erreur fichier : ' + e.message), 0); }
})();

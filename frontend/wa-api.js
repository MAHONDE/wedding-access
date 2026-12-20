/* Wedding Access · API Client */
;(function (global) {
  'use strict';

  const cfg = () => global.WA_CONFIG || { apiBase: '/api' };

  let _token = localStorage.getItem('wa_token') || null;

  function setToken(t) {
    _token = t;
    if (t) localStorage.setItem('wa_token', t);
    else localStorage.removeItem('wa_token');
  }

  async function req(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (_token) headers['Authorization'] = 'Bearer ' + _token;
    const res = await fetch(cfg().apiBase + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      setToken(null);
      global.dispatchEvent(new Event('wa:auth-expired'));
      throw httpError('Session expirée', 401);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    if (!res.ok) throw httpError(data?.message || data || res.statusText, res.status);
    return data;
  }

  function httpError(message, status) {
    const err = new Error(message);
    err.status = status;
    return err;
  }

  async function uploadFile(path, formData) {
    const headers = {};
    if (_token) headers['Authorization'] = 'Bearer ' + _token;
    const res = await fetch(cfg().apiBase + path, {
      method: 'POST',
      headers, // No Content-Type — browser sets multipart boundary automatically
      body: formData,
    });
    if (res.status === 401) {
      setToken(null);
      global.dispatchEvent(new Event('wa:auth-expired'));
      throw new Error('Session expirée');
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    if (!res.ok) throw new Error(data?.message || data || res.statusText);
    return data;
  }

  async function fetchFile(path) {
    const headers = {};
    if (_token) headers['Authorization'] = 'Bearer ' + _token;
    const res = await fetch(cfg().apiBase + path, { headers });
    if (res.status === 401) {
      setToken(null);
      global.dispatchEvent(new Event('wa:auth-expired'));
      throw httpError('Session expirée', 401);
    }
    if (!res.ok) throw httpError('Téléchargement échoué', res.status);
    return res.blob();
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Safari needs the URL to stay valid for a moment after the click
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function downloadBlob(path, filename) {
    saveBlob(await fetchFile(path), filename || 'download.pdf');
  }

  /* ── ZIP (stored, no compression: PDFs are already compressed) ── */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* files: [{ name, data: Uint8Array }] → Blob application/zip */
  function buildZip(files) {
    const enc  = new TextEncoder();
    const now  = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const UTF8 = 0x0800; // general purpose flag bit 11: names are UTF-8
    const parts = [], central = [];
    let offset = 0;

    for (const f of files) {
      const name = enc.encode(f.name);
      const size = f.data.length;
      const crc  = crc32(f.data);

      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, UTF8, true);
      lh.setUint16(8, 0, true);
      lh.setUint16(10, time, true);
      lh.setUint16(12, date, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, size, true);
      lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      parts.push(lh, name, f.data);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, UTF8, true);
      cd.setUint16(10, 0, true);
      cd.setUint16(12, time, true);
      cd.setUint16(14, date, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, size, true);
      cd.setUint32(24, size, true);
      cd.setUint16(28, name.length, true);
      cd.setUint32(42, offset, true);
      central.push(cd, name);

      offset += 30 + name.length + size;
      if (offset > 0xFFFFFFFF) throw new Error('Archive trop volumineuse (plus de 4 Go).');
    }

    const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  function safeFileName(label) {
    return String(label || '')
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .substring(0, 200);
  }

  /* Same naming rule as the server (InvitationsService.buildGuestFileName) */
  function guestFileBase(g) {
    const label = (g.type === 'COUPLE' && g.companionName)
      ? `${g.primaryName} et ${g.companionName}`
      : g.primaryName;
    return safeFileName(label) || 'Invitation';
  }

  /* Generates (same QR code) then fetches the PDF of every guest, and saves one ZIP.
     opts.onProgress(done, total) · opts.control.cancelled = true stops after the requests in flight. */
  async function downloadAllInvitations(guests, zipName, opts = {}) {
    const { onProgress, control = {} } = opts;
    const total   = guests.length;
    const results = new Array(total);
    const failures = [];
    let next = 0, done = 0, ok = 0, fatal = null;

    async function fetchOne(g) {
      let lastErr;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const inv  = await post(`/invitations/${g.id}`);
          const blob = await fetchFile(`/invitations/${inv.id}/download`);
          return new Uint8Array(await blob.arrayBuffer());
        } catch (e) {
          lastErr = e;
          if (e.status && e.status < 500) break; // business error: retrying will not help
        }
      }
      throw lastErr;
    }

    async function worker() {
      while (!fatal && !control.cancelled) {
        const i = next++;
        if (i >= total) return;
        try {
          results[i] = await fetchOne(guests[i]);
          ok++;
        } catch (e) {
          if (e.status === 401) { fatal = e; return; }
          failures.push({ guest: guests[i], message: e.message || String(e) });
          // Same error on the first guests (template missing, QR zone not set…): stop early
          if (ok === 0 && failures.length >= 3) { fatal = e; return; }
        }
        done++;
        if (onProgress) onProgress(done, total);
      }
    }

    await Promise.all([worker(), worker(), worker()]);
    if (fatal) throw fatal;
    if (control.cancelled) return { cancelled: true, ok, failures, total };
    if (ok === 0) throw new Error('Aucune invitation n\'a pu être préparée.');

    const used  = new Set();
    const files = [];
    guests.forEach((g, i) => {
      if (!results[i]) return;
      const base = guestFileBase(g);
      let name = `${base}.pdf`;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).pdf`;
      used.add(name.toLowerCase());
      files.push({ name, data: results[i] });
    });

    saveBlob(buildZip(files), (safeFileName(zipName) || 'Invitations') + '.zip');
    return { cancelled: false, ok, failures, total };
  }

  const get   = (p)    => req('GET',    p);
  const post  = (p, b) => req('POST',   p, b);
  const put   = (p, b) => req('PUT',    p, b);
  const del   = (p)    => req('DELETE', p);
  const patch = (p, b) => req('PATCH',  p, b);

  /* Build URL for a stored file (served by /files/:type/:filename) */
  function fileUrl(filePath, type) {
    if (!filePath) return null;
    const fn = filePath.replace(/\\/g, '/').split('/').pop();
    return cfg().apiBase + '/files/' + type + '/' + fn;
  }

  global.WA = {
    /* ── Auth ── */
    auth: {
      login:    (email, password) => post('/auth/login', { email, password }),
      me:       ()                => get('/auth/me'),
      logout:   ()                => { setToken(null); },
      setToken,
      getToken: () => _token,
    },

    /* ── Branding ── */
    branding: {
      get:             ()     => get('/branding'),
      update:          (data) => patch('/branding', data),
      uploadMonogram:  (file) => {
        const fd = new FormData(); fd.append('file', file);
        return uploadFile('/branding/monogram', fd);
      },
      deleteMonogram:  ()     => req('DELETE', '/branding/monogram'),
      uploadLogo:      (file) => {
        const fd = new FormData(); fd.append('file', file);
        return uploadFile('/branding/logo', fd);
      },
      deleteLogo:      ()     => req('DELETE', '/branding/logo'),
      fileUrl,
    },

    /* ── Ceremonies ── */
    ceremonies: {
      list:   ()       => get('/ceremonies'),
      get:    (id)     => get(`/ceremonies/${id}`),
      create: (d)      => post('/ceremonies', d),
      update: (id, d)  => put(`/ceremonies/${id}`, d),
    },

    /* ── Guests ── */
    guests: {
      list:   (cId, q) => get(`/guests?ceremonyId=${cId || ''}${q ? '&q=' + encodeURIComponent(q) : ''}`),
      get:    (id)     => get(`/guests/${id}`),
      create: (d)      => post('/guests', d),
      update: (id, d)  => put(`/guests/${id}`, d),
      delete: (id)     => del(`/guests/${id}`),
      import: (cId, csv) => post('/guests/import', { ceremonyId: cId, csv }),
      stats:  (cId)   => get(`/guests/stats${cId ? '?ceremonyId=' + cId : ''}`),
    },

    /* ── QR codes ── */
    qr: {
      generate:   (guestId) => post(`/qr/${guestId}`),
      regenerate: (guestId) => post(`/qr/${guestId}`),
    },

    /* ── Templates ── */
    templates: {
      upload: (ceremonyId, file, name) => {
        const fd = new FormData();
        fd.append('file', file);
        if (name) fd.append('name', name);
        return uploadFile(`/templates/${ceremonyId}`, fd);
      },
      getActive:  (ceremonyId) => get(`/templates/${ceremonyId}`),
      setQrZone:  (ceremonyId, config) => post(`/templates/${ceremonyId}/qr-zone`, config),
      deactivate: (ceremonyId) => del(`/templates/${ceremonyId}`),
    },

    /* ── Invitations ── */
    invitations: {
      generate: (guestId) => post(`/invitations/${guestId}`),
      regenerate: (guestId) => post(`/invitations/${guestId}/regenerate`),
      bulk: (ceremonyId) => post('/invitations/bulk', { ceremonyId }),
      generateAndDownload: async (guestId) => {
        const inv = await post(`/invitations/${guestId}`);
        await downloadBlob(`/invitations/${inv.id}/download`, inv.fileName || `invitation-${guestId}.pdf`);
        return inv;
      },
      regenerateAndDownload: async (guestId) => {
        const inv = await post(`/invitations/${guestId}/regenerate`);
        await downloadBlob(`/invitations/${inv.id}/download`, inv.fileName || `invitation-${guestId}.pdf`);
        return inv;
      },
      download: (id, fileName) => downloadBlob(`/invitations/${id}/download`, fileName || 'invitation.pdf'),
      downloadAll: downloadAllInvitations,
      updateStatus: (id, status) => patch(`/invitations/${id}/status`, { status }),
    },

    /* ── Seating ── */
    tables: {
      list:   (cId)    => get(`/seating?ceremonyId=${cId}`),
      create: (d)      => post('/seating', d),
      update: (id, d)  => put(`/seating/${id}`, d),
      delete: (id)     => del(`/seating/${id}`),
      assign: (guestId, tableId) => patch('/seating/assign', { guestId, tableId }),
    },

    /* ── Scans ── */
    scan: {
      verify:    (token, deviceInfo) => post('/scans/verify',     { token, deviceInfo }),
      markEntry: (token, deviceInfo) => post('/scans/mark-entry', { token, deviceInfo }),
      history:   (cId, p)            => get(`/scans/history?ceremonyId=${cId || ''}&page=${p || 1}`),
    },

    /* ── Live stats ── */
    stats: {
      live: (cId) => get(`/stats/live?ceremonyId=${cId}`),
    },

    /* ── Users ── */
    users: {
      list:   ()       => get('/users'),
      create: (d)      => post('/users', d),
      update: (id, d)  => put(`/users/${id}`, d),
      delete: (id)     => del(`/users/${id}`),
    },

    /* Utility */
    fileUrl,
  };
})(window);

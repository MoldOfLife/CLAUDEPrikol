/**
 * A stand-in for Google: the token exchange and as much of the Gmail API as the site uses, with a made-up mailbox.
 * For the tests and for looking at the page without a real mailbox. All people, companies and numbers are invented.
 */
const b64 = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('base64url');
const json = (/** @type {unknown} */ v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
export const SCOPES = 'openid email https://www.googleapis.com/auth/gmail.modify';

/** @param {{ mail: string, clientId?: string, now?: () => number }} o */
export function fakeGmail({ mail, clientId = 'cid', now = Date.now }) {
  /** @type {Map<string, { id: string, historyId: string, messages: any[] }>} */
  const threads = new Map();
  /** @type {{ id: string, kind: string, m: any }[]} */
  const history = [];
  /** @type {{ method: string, path: string }[]} */
  const calls = [];
  const state = { h: 1000, key: 'refresh-1', dead: false, fail: /** @type {null|{ status: number, body: unknown, times: number }} */ (null), scope: SCOPES, email: mail, revoked: /** @type {string[]} */ ([]) };
  let ids = 0x18f0000000000;
  const note = (/** @type {string} */ kind, /** @type {any} */ m) => { state.h++; history.push({ id: String(state.h), kind, m: { id: m.id, threadId: m.threadId, labelIds: [...m.labelIds] } }); const t = threads.get(m.threadId); if (t) t.historyId = String(state.h); };

  return {
    state, calls, threads,
    /**
     * A message that has come in (or was sent). `html` or `text`; `files`: [name, type, size].
     * @param {{ thread?: string, from: string, to?: string, cc?: string, subject: string, text?: string, html?: string, t?: number, zone?: string, read?: boolean, files?: [string, string, number][], headers?: Record<string, string>, labels?: string[] }} x
     */
    add(x) {
      const id = (ids++).toString(16), threadId = x.thread ?? id, t = x.t ?? now(), sent = x.from.includes(mail);
      const headers = [['From', x.from], ['To', x.to ?? mail], ...(x.cc ? [['Cc', x.cc]] : []), ['Subject', x.subject], ['Date', `${new Date(t).toUTCString().replace(' GMT', '')} ${x.zone ?? '+0000'}`], ...Object.entries(x.headers ?? {})].map(([name, value]) => ({ name, value }));
      const part = (/** @type {string} */ mimeType, /** @type {string} */ body) => ({ mimeType, filename: '', headers: [{ name: 'Content-Type', value: `${mimeType}; charset="UTF-8"` }], body: { size: body.length, data: b64(body) } });
      const words = (x.text ?? String(x.html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      const parts = [...(x.text !== undefined ? [part('text/plain', x.text)] : []), ...(x.html ? [part('text/html', x.html)] : []), ...(x.files ?? []).map(([filename, mimeType, size]) => ({ mimeType, filename, headers: [{ name: 'Content-Disposition', value: `attachment; filename="${filename}"` }], body: { size, attachmentId: `att-${filename}` } }))];
      const m = {
        id, threadId, internalDate: String(t), snippet: words.slice(0, 190).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;'),
        labelIds: x.labels ?? (sent ? ['SENT'] : ['INBOX', ...(x.read ? [] : ['UNREAD'])]), payload: { mimeType: 'multipart/mixed', filename: '', headers, body: { size: 0 }, parts },
      };
      const th = threads.get(threadId) ?? { id: threadId, historyId: '0', messages: [] };
      th.messages.push(m); threads.set(threadId, th);
      note('messagesAdded', m);
      return threadId;
    },
    /** Read or marked as unread in Gmail itself. */
    label(/** @type {string} */ thread, /** @type {boolean} */ unread) {
      for (const m of threads.get(thread)?.messages ?? []) {
        if (m.labelIds.includes('UNREAD') === unread) continue;
        m.labelIds = unread ? [...m.labelIds, 'UNREAD'] : m.labelIds.filter((/** @type {string} */ l) => l !== 'UNREAD');
        note(unread ? 'labelsAdded' : 'labelsRemoved', m);
      }
    },
    /** @type {(url: any, init?: any) => Promise<Response>} */
    fetch: async (url, init = {}) => {
      const u = new URL(String(url)), method = init.method ?? 'GET', form = new URLSearchParams(typeof init.body === 'string' ? '' : init.body ?? '');
      calls.push({ method, path: u.host === 'gmail.googleapis.com' ? u.pathname.replace('/gmail/v1/users/me', '') : u.pathname });
      if (u.href === 'https://oauth2.googleapis.com/token') {
        if (form.get('grant_type') === 'refresh_token') return state.dead || form.get('refresh_token') !== state.key ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'access-1', expires_in: 3599, scope: state.scope });
        const claims = { iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(now() / 1000) + 600, email: state.email, email_verified: true };
        return json({ access_token: 'access-1', refresh_token: state.key, scope: state.scope, id_token: `h.${b64(JSON.stringify(claims))}.s` });
      }
      if (u.href === 'https://oauth2.googleapis.com/revoke') { state.revoked.push(String(form.get('token'))); state.dead = true; return json({}); }
      if (u.host !== 'gmail.googleapis.com') throw new Error(`not Google: ${u.host}`);
      if (new Headers(init.headers).get('authorization') !== 'Bearer access-1' || state.dead) return json({ error: { code: 401 } }, 401);
      if (state.fail && state.fail.times-- > 0) return json(state.fail.body, state.fail.status);
      const path = u.pathname.replace('/gmail/v1/users/me', ''), full = u.searchParams.get('format') === 'full';
      const wanted = u.searchParams.getAll('metadataHeaders').map((x) => x.toLowerCase());
      const view = (/** @type {any} */ m) => (full ? m : { ...m, payload: { headers: m.payload.headers.filter((/** @type {any} */ h) => wanted.includes(h.name.toLowerCase())) } });
      if (path === '/profile') return json({ emailAddress: mail, historyId: String(state.h) });
      if (path === '/threads') {
        const all = [...threads.values()].filter((t) => t.messages.some((m) => !m.labelIds.includes('TRASH') && !m.labelIds.includes('SPAM'))).sort((a, b) => Number(b.messages.at(-1).internalDate) - Number(a.messages.at(-1).internalDate));
        const from = Number(u.searchParams.get('pageToken') ?? 0), n = Number(u.searchParams.get('maxResults') ?? 100);
        return json({ threads: all.slice(from, from + n).map(({ id, historyId }) => ({ id, historyId, snippet: '' })), ...(from + n < all.length ? { nextPageToken: String(from + n) } : {}) });
      }
      if (path === '/history') {
        const since = Number(u.searchParams.get('startHistoryId'));
        if (since < 1000) return json({ error: { code: 404, status: 'NOT_FOUND' } }, 404);
        return json({ historyId: String(state.h), history: history.filter((x) => Number(x.id) > since).map((x) => ({ id: x.id, messages: [x.m], [x.kind]: [{ message: x.m }] })) });
      }
      const [, what, id, act] = path.split('/');
      const th = what === 'threads' ? threads.get(id) : null, m = what === 'messages' ? [...threads.values()].flatMap((t) => t.messages).find((x) => x.id === id) : null;
      if (!th && !m) return json({ error: { code: 404 } }, 404);
      if (act === 'modify' && th && method === 'POST') {
        const { removeLabelIds = [] } = JSON.parse(init.body);
        for (const x of th.messages) if (x.labelIds.some((/** @type {string} */ l) => removeLabelIds.includes(l))) { x.labelIds = x.labelIds.filter((/** @type {string} */ l) => !removeLabelIds.includes(l)); note('labelsRemoved', x); }
        return json({ id });
      }
      return json(th ? { ...th, messages: th.messages.map(view) } : view(m));
    },
  };
}

/** A night of made-up mail, `now` = the end of it. Returns the threads by name. @param {ReturnType<typeof fakeGmail>} g @param {number} now */
export function fillNight(g, now) {
  const min = (/** @type {number} */ n) => now - n * 60_000, me = 'Night Desk <night@ourcarrier.example>', day = 'Day Desk <day@ourcarrier.example>', NIGHT = 'night@ourcarrier.example';
  const clock = (/** @type {number} */ t, /** @type {number} */ zone) => new Date(t + zone * 3_600_000).toLocaleString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(' at ', ' ');
  const brief = (/** @type {number} */ t, /** @type {number} */ zone) => new Date(t + zone * 3_600_000).toLocaleString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const T = /** @type {Record<string, string>} */ ({});
  T.parking = g.add({ t: min(330), from: 'Office <office@ourcarrier.example>', to: NIGHT, subject: 'New parking rules at the yard from Monday', text: 'Please park bobtails along the north fence starting Monday.', read: true });
  T.pay = g.add({ t: min(262), zone: '-0600', from: 'Lena Ortiz <lena@northfield.example>', subject: 'Load 70000027 // Order S100027 // Detention Request', html: '<p>Hello,</p><p>Received, we are checking the times with the receiver.</p><p>Thank you,<br>Lena Ortiz</p>', read: true });
  T.pod = g.add({ t: min(214), from: 'Doe, John Paul <driver@mail.example>', subject: 'Load 70000027 // Order S100027 // Truck 400027 // Empty & POD Attached', text: 'Empty at 1:15. POD attached.', files: [['POD_70000027.jpg', 'image/jpeg', 1_420_000]], read: true });
  T.answered = g.add({ t: min(190), zone: '-0700', from: 'Sam Whitlock <sam@ridgeway.example>', subject: 'Status Update Request // Load #70000031 // Order #S100031', text: 'Hi, can you send a location and ETA for this one?\nReno, NV to Denver, CO.\n\nSam', read: true });
  g.add({ thread: T.answered, t: min(185), zone: '+0200', from: me, to: 'sam@ridgeway.example', subject: 'Re: Status Update Request // Load #70000031 // Order #S100031', text: `Hi Sam, the driver is in Elko, NV. ETA to Denver is 2:10 PM MST, on time.\n\nOn ${brief(min(190), 2)} Sam Whitlock <sam@ridgeway.example> wrote:\n> Hi, can you send a location and ETA for this one?` });
  T.flat = g.add({ t: min(96), from: day, to: NIGHT, subject: 'Order P100012 // Truck 408 // Roe, Richard // Flat tire // Springfield, IL', text: 'Driver is on the shoulder at I-55 mile 98. Tire service is 40 minutes out.\nPlease check with him at 9 and tell the broker.', read: true });
  T.rate = g.add({ t: min(71), zone: '-0500', from: 'Marcus Hale <marcus@cedarline.example>', subject: 'Cedarline Freight - Load #70000044 - Rate Confirmation', html: '<div>Hi team,</div><div><br></div><div>Rate confirmation is attached. Pickup: Toledo, OH 43604, today 9:00 AM. Delivery: Nashville, TN 37207.</div><div>Please sign and send driver info.</div>', files: [['RateCon_70000044.pdf', 'application/pdf', 186_000]] });
  // added to somebody else's long chain, everything before it is only in the quotes (an Outlook letter)
  const q = (/** @type {string} */ who, /** @type {string} */ a, /** @type {number} */ t, /** @type {string} */ to, /** @type {string} */ body) => `<div style="border:none;border-top:solid #E1E1E1 1.0pt"><p class="MsoNormal"><b>From:</b> ${who} &lt;${a}&gt;<br><b>Sent:</b> ${clock(t, -6)}<br><b>To:</b> ${to}<br><b>Subject:</b> RE: Load 70000019 // Order S100019 // Macon, GA to Mobile, AL</p></div>${body.split('\n').map((x) => `<p class="MsoNormal">${x || '&nbsp;'}</p>`).join('')}`;
  T.chain = g.add({
    t: min(38), zone: '-0600', from: 'Priya Nolan <priya@bluefin.example>', to: NIGHT, cc: 'Carl Webb <carl@bluefin.example>', subject: 'RE: Load 70000019 // Order S100019 // Macon, GA to Mobile, AL',
    html: `<style>p.MsoNormal{margin:0}</style><p class="MsoNormal">Adding the after hours team.</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Receiver opens at 6. Can you confirm he will make it, and send his trailer number for the gate?</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Thank you,</p><p class="MsoNormal">Priya Nolan</p><p class="MsoNormal">Bluefin Logistics | 555-0142</p><p class="MsoNormal">This email is confidential and intended only for the person it is addressed to.</p>`
      + q('Carl Webb', 'carl@bluefin.example', min(395), 'Priya Nolan', 'Receiver moved the appointment from 8 to 6 AM. Please make sure the carrier knows.\n\nCarl')
      + q('Day Desk', 'day@ourcarrier.example', min(610), 'Priya Nolan', 'He is loaded and rolling.\n\nDay Desk')
      + q('Priya Nolan', 'priya@bluefin.example', min(655), 'Day Desk', 'Did he get loaded in Macon?\n\nPriya')
      + q('Day Desk', 'day@ourcarrier.example', min(1390), 'Priya Nolan', 'Driver info: Poe, Alan, truck 400019. He will be at the shipper at noon.'),
  });
  T.track = g.add({ t: min(12), from: 'Tracking Desk <alerts@tracking.example>', subject: 'Alert: Driver Not Tracking - Load #70000031', text: 'Location updates for load 70000031 stopped at 1:48 AM MST.\nPlease ask the driver to turn tracking back on.' });
  T.eta = g.add({ t: min(620), zone: '-0600', from: 'Dana Whitfield <dana@northfield.example>', subject: 'Load 70000008 // Order S100008 // Truck 400008 Doe, John Paul', text: 'Is he loaded in Joliet?', read: true });
  g.add({ thread: T.eta, t: min(601), zone: '+0200', from: me, to: 'dana@northfield.example', subject: 'Re: Load 70000008 // Order S100008 // Truck 400008 Doe, John Paul', text: 'Loaded & Rolling. Driver left Joliet at 4:05 PM CST.' });
  g.add({ thread: T.eta, t: min(3), zone: '-0600', from: 'Dana Whitfield <dana@northfield.example>', subject: 'RE: Load 70000008 // Order S100008 // Truck 400008 Doe, John Paul', text: `Hello,\nWe need an ETA on this load right away, the receiver is asking.\nIs the driver still good for the 8:00 AM appointment?\n\nOn ${brief(min(601), -6)} Night Desk <${NIGHT}> wrote:\n> Loaded & Rolling. Driver left Joliet at 4:05 PM CST.` });
  return T;
}

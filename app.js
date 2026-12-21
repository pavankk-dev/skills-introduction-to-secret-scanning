/* Honest Distraction Tracker
 * Works in two modes:
 *  - Cloud mode: Supabase (Postgres + Auth), when SUPABASE_URL and SUPABASE_KEY are set in config.js.
 *  - Local mode: browser localStorage, when they are empty. Export/Import CSV moves data between modes.
 */
(() => {
  'use strict';

  const CFG = window.TRACKER_CONFIG || {};
  const AD = window.ANTIDOTES || [];
  const byName = new Map(AD.map((a) => [a.name, a]));
  const LIMIT = Math.max(1, Number(CFG.DAILY_LIMIT_MINUTES) || 30);
  const CLOUD = Boolean(CFG.SUPABASE_URL && CFG.SUPABASE_KEY);
  const LS_KEY = 'hdt.entries.v1';
  const QUICK = [1, 2, 3, 4, 5, 6, 10, 11, 17, 21, 28, 22];
  const COLS = ['id', 'logged_at', 'local_day', 'local_hour', 'distraction', 'grp', 'force', 'minutes', 'outcome', 'trigger_note', 'antidote_used'];
  const $ = (id) => document.getElementById(id);

  let sb = null;
  let currentUser = null;
  const state = { period: 'week', anchor: new Date(), rows: [], prevRows: [], loading: false, tableLimit: 50 };

  // ---------- dates (all in the browser's local time) ----------
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
  const isWorkday = (d) => d.getDay() >= 1 && d.getDay() <= 5;
  const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
  const todayDate = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
  const fDay = d3.timeFormat('%d %b');
  const fDayLong = d3.timeFormat('%A %d %B %Y');
  const fMonth = d3.timeFormat('%B %Y');
  const fMonShort = d3.timeFormat('%b');

  function daysBetween(s, e) { const out = []; for (let d = s; d <= e; d = addDays(d, 1)) out.push(d); return out; }

  function periodRange(p, a) {
    const y = a.getFullYear(), m = a.getMonth();
    if (p === 'day') { const d = new Date(y, m, a.getDate()); return { start: d, end: d, label: fDayLong(d), bucket: 'hour', noun: 'day' }; }
    if (p === 'week') { const s = mondayOf(a), e = addDays(s, 4); return { start: s, end: e, label: `Week of ${fDay(s)} – ${fDay(e)} ${e.getFullYear()}`, bucket: 'day', noun: 'week' }; }
    if (p === 'month') { const s = new Date(y, m, 1), e = new Date(y, m + 1, 0); return { start: s, end: e, label: fMonth(s), bucket: 'day', noun: 'month' }; }
    if (p === 'half') { const s = new Date(y, m - 5, 1), e = new Date(y, m + 1, 0); return { start: s, end: e, label: `${fMonShort(s)} ${s.getFullYear()} – ${fMonth(e)}`, bucket: 'week', noun: '6 months' }; }
    const s = new Date(y, 0, 1), e = new Date(y, 11, 31);
    return { start: s, end: e, label: String(y), bucket: 'month', noun: 'year' };
  }
  function shiftAnchor(p, a, dir) {
    const y = a.getFullYear(), m = a.getMonth();
    if (p === 'day') return addDays(a, dir);
    if (p === 'week') return addDays(a, 7 * dir);
    if (p === 'month') return new Date(y, m + dir, 1);
    if (p === 'half') return new Date(y, m + 6 * dir, 1);
    return new Date(y + dir, 0, 1);
  }

  // ---------- formatting ----------
  const fmtMin = (m) => { m = Math.round(Number(m) || 0); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`; };
  const fmtInt = d3.format(',');
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
  function setText(id, t) { const el = $(id); if (el) el.textContent = t; }
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3500); }
  const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'l-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

  // ---------- storage ----------
  const Local = {
    all() { try { const v = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } },
    write(rows) { localStorage.setItem(LS_KEY, JSON.stringify(rows)); },
    async range(from, to) { return this.all().filter((r) => r.local_day >= from && r.local_day <= to).sort((a, b) => String(b.logged_at).localeCompare(String(a.logged_at))); },
    async insert(rows) { const all = this.all(); for (const r of rows) all.push({ ...r, id: r.id || uid() }); this.write(all); },
    async remove(id) { this.write(this.all().filter((r) => r.id !== id)); },
  };
  const Cloud = {
    async range(from, to) {
      let out = [];
      for (let i = 0; ; i += 1000) {
        const { data, error } = await sb.from('distractions').select(COLS.join(','))
          .gte('local_day', from).lte('local_day', to)
          .order('logged_at', { ascending: false }).range(i, i + 999);
        if (error) throw error;
        out = out.concat(data || []);
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async insert(rows) {
      const clean = rows.map((r) => { const o = {}; for (const c of COLS) if (c !== 'id' && r[c] !== undefined) o[c] = r[c]; return o; });
      for (let i = 0; i < clean.length; i += 500) {
        const { error } = await sb.from('distractions').insert(clean.slice(i, i + 500));
        if (error) throw error;
      }
    },
    async remove(id) { const { error } = await sb.from('distractions').delete().eq('id', id); if (error) throw error; },
  };
  let useCloud = CLOUD;
  const Store = () => (useCloud ? Cloud : Local);

  // ---------- validation for logged and imported rows ----------
  function normalise(r) {
    const a = byName.get(String(r.distraction || '').trim());
    const minutes = Math.round(Number(r.minutes));
    const day = String(r.local_day || '').trim();
    const hour = Number(r.local_hour);
    if (!a || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(minutes) || minutes < 0 || minutes > 600 || !(hour >= 0 && hour <= 23)) return null;
    const outcome = r.outcome === 'resisted' ? 'resisted' : 'gave in';
    const at = r.logged_at && !isNaN(new Date(r.logged_at)) ? new Date(r.logged_at).toISOString() : new Date(parseYmd(day).setHours(hour)).toISOString();
    return {
      logged_at: at, local_day: day, local_hour: Math.floor(hour), distraction: a.name, grp: a.group, force: a.force,
      minutes, outcome, trigger_note: String(r.trigger_note || '').slice(0, 200),
      antidote_used: r.antidote_used === true || String(r.antidote_used).toLowerCase() === 'true' || r.antidote_used === 'yes',
    };
  }

  // ---------- statistics ----------
  function stats(rows, range) {
    const t = todayDate();
    const lastDay = range.end < t ? range.end : t;
    const workdays = range.start > t ? [] : daysBetween(range.start, lastDay).filter(isWorkday);
    const resisted = rows.filter((r) => r.outcome === 'resisted').length;
    const minutes = d3.sum(rows, (r) => +r.minutes || 0);
    const wdRows = rows.filter((r) => isWorkday(parseYmd(r.local_day)));
    const daysWithEntries = new Set(wdRows.map((r) => r.local_day));
    const perDay = d3.rollup(wdRows, (v) => d3.sum(v, (r) => +r.minutes || 0), (r) => r.local_day);
    const overLimit = workdays.filter((d) => (perDay.get(ymd(d)) || 0) > LIMIT).length;
    return {
      entries: rows.length, minutes, resisted, gaveIn: rows.length - resisted, resistRate: pct(resisted, rows.length),
      workdays: workdays.length, daysLogged: workdays.filter((d) => daysWithEntries.has(ymd(d))).length,
      avgPerWorkday: workdays.length ? d3.sum(wdRows, (r) => +r.minutes || 0) / workdays.length : 0,
      entriesPerWorkday: workdays.length ? wdRows.length / workdays.length : 0,
      overLimit,
    };
  }

  // ---------- loading ----------
  async function load() {
    const range = periodRange(state.period, state.anchor);
    const prev = periodRange(state.period, shiftAnchor(state.period, state.anchor, -1));
    setText('periodLabel', range.label);
    state.tableLimit = 50;
    state.loading = true;
    try {
      const all = await Store().range(ymd(prev.start), ymd(range.end));
      const inRange = (r, rg) => r.local_day >= ymd(rg.start) && r.local_day <= ymd(rg.end) && (state.period !== 'week' || isWorkday(parseYmd(r.local_day)));
      state.rows = all.filter((r) => inRange(r, range));
      state.prevRows = all.filter((r) => inRange(r, prev));
      render(range, prev);
    } catch (e) {
      console.error(e);
      toast('Could not load entries: ' + (e.message || e));
    } finally { state.loading = false; }
    if (!useCloud) return;
    const n = Local.all().length;
    $('uploadBanner').hidden = n === 0;
    setText('localCount', fmtInt(n));
  }

  // ---------- rendering ----------
  function delta(el, cur, prev, { lowerIsBetter, unit = '', label }) {
    const node = $(el);
    if (!node) return;
    node.className = 'delta';
    if (prev == null || !isFinite(prev) || (!cur && !prev)) { node.textContent = ''; return; }
    const d = cur - prev;
    if (Math.abs(d) < 0.05) { node.textContent = `No change ${label}`; node.classList.add('muted'); return; }
    const good = lowerIsBetter ? d < 0 : d > 0;
    node.textContent = `${d > 0 ? '+' : '−'}${Math.abs(d) >= 10 ? Math.round(Math.abs(d)) : Math.abs(d).toFixed(1).replace(/\.0$/, '')}${unit} ${label}`;
    node.classList.add(good ? 'good' : 'badc');
  }

  function render(range, prev) {
    const s = stats(state.rows, range);
    const p = stats(state.prevRows, prev);
    const vs = `vs previous ${range.noun}`;
    setText('kEntries', fmtInt(s.entries));
    setText('kMinutes', fmtMin(s.minutes));
    setText('kResist', `${s.resistRate}%`);
    if (state.period === 'day') {
      setText('kAvg', fmtMin(s.minutes));
      setText('dAvg', s.minutes > LIMIT ? `Over your ${LIMIT} min limit` : `Within your ${LIMIT} min limit`);
      setText('kDays', s.entries ? 'Logged' : (s.workdays ? 'Not yet' : '—'));
      delta('dEntries', s.entries, p.entries ? p.entries : null, { lowerIsBetter: true, label: 'vs previous day' });
      delta('dMinutes', s.minutes, p.entries ? p.minutes : null, { lowerIsBetter: true, unit: ' min', label: 'vs previous day' });
    } else {
      setText('kAvg', fmtMin(s.avgPerWorkday));
      setText('dAvg', s.workdays ? `${s.overLimit} of ${s.workdays} working days over your ${LIMIT} min limit` : 'No working days yet');
      setText('kDays', `${s.daysLogged} / ${s.workdays}`);
      delta('dEntries', s.entriesPerWorkday, p.entries ? p.entriesPerWorkday : null, { lowerIsBetter: true, label: `per working day ${vs}` });
      delta('dMinutes', s.avgPerWorkday, p.entries ? p.avgPerWorkday : null, { lowerIsBetter: true, unit: ' min', label: `per working day ${vs}` });
    }
    delta('dResist', s.resistRate, p.entries ? p.resistRate : null, { lowerIsBetter: false, unit: ' pts', label: vs });

    const top = topList(state.rows);
    const hours = hourCounts(state.rows);
    const peak = hours.reduce((a, b) => (b.count > a.count ? b : a), { hour: null, count: 0 });

    // takeaway
    const tk = $('takeaway');
    if (!s.entries) tk.textContent = `No distractions logged for this ${range.noun} yet. Log the next one the moment you notice it.`;
    else tk.textContent = `This ${range.noun}: ${fmtInt(s.entries)} distractions, ${fmtMin(s.minutes)} lost, ${s.resistRate}% of urges resisted. Most frequent: ${top[0].distraction} (${top[0].count}×).` + (peak.hour != null && peak.count ? ` Peak hour: ${peak.hour}:00.` : '');

    // prescription
    const rx = $('rxText');
    rx.replaceChildren();
    if (!top.length) { rx.className = 'muted'; rx.textContent = 'No entries in this period yet. Once you log a few, your main distraction and its antidote appear here.'; }
    else {
      rx.className = '';
      const a = byName.get(top[0].distraction);
      const advice = { Threat: 'It is a Threat pull: calm the body first (two physiological sighs), then shrink the task.', Cue: 'It is a Cue pull: remove the cue and add friction before your next block.', Fog: 'It is a Fog pull: move, get light, and raise the challenge with a timer.' };
      const add = (tag, text) => { const n = document.createElement(tag); n.textContent = text; rx.append(n); return n; };
      add('b', top[0].distraction);
      add('span', ` is your main distraction this ${range.noun} (${top[0].count} times, ${fmtMin(top[0].minutes)}). `);
      if (a) {
        add('span', advice[a.force] + ' ');
        add('span', `Take the antidote on page ${a.page} of The Focus Tonic. Quick dose: ${a.quick}`);
      }
      if (peak.hour != null && peak.count) add('span', ` Distractions peak at ${peak.hour}:00–${peak.hour + 1}:00, so run the five-step formula just before then.`);
    }

    drawTrend(range);
    drawTop(top);
    drawHours(hours);
    drawForces();
    const showHeat = state.period === 'half' || state.period === 'year';
    $('heatCard').hidden = !showHeat;
    if (showHeat) drawHeat(range);
    drawTable();
  }

  function topList(rows) {
    return Array.from(d3.rollup(rows, (v) => ({ count: v.length, minutes: d3.sum(v, (r) => +r.minutes || 0) }), (r) => r.distraction),
      ([distraction, o]) => ({ distraction, ...o, page: byName.get(distraction)?.page ?? null }))
      .sort((a, b) => b.count - a.count || b.minutes - a.minutes);
  }
  function hourCounts(rows) {
    const c = d3.rollup(rows, (v) => v.length, (r) => +r.local_hour);
    const hs = [...c.keys()];
    const lo = Math.min(13, ...hs), hi = Math.max(23, ...hs);
    return d3.range(lo, hi + 1).map((hour) => ({ hour, count: c.get(hour) || 0 }));
  }

  // tooltip helper
  function tipFor(el) {
    let tip = el.querySelector('.tip');
    if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; el.append(tip); }
    return {
      show(ev, text) {
        tip.textContent = text; tip.hidden = false;
        const b = el.getBoundingClientRect();
        let x = ev.clientX - b.left + 12; const w = tip.offsetWidth;
        if (x + w > b.width) x = Math.max(0, ev.clientX - b.left - w - 12);
        tip.style.left = x + 'px'; tip.style.top = Math.max(0, ev.clientY - b.top - 34) + 'px';
      },
      hide() { tip.hidden = true; },
    };
  }
  function emptyChart(el, text) { el.replaceChildren(); const p = document.createElement('p'); p.className = 'empty'; p.textContent = text; el.append(p); }
  function gridY(svg, y, W, m, ticks, fmt) {
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(ticks).tickFormat(fmt).tickSize(-(W - m.l - m.r)))
      .call((g) => { g.select('.domain').remove(); g.selectAll('line').attr('stroke', 'var(--line)'); });
  }

  function trendBuckets(range) {
    const rows = state.rows;
    const mk = (key, label, sub, limit) => {
      const gave = d3.sum(sub.filter((r) => r.outcome !== 'resisted'), (r) => +r.minutes || 0);
      const res = d3.sum(sub.filter((r) => r.outcome === 'resisted'), (r) => +r.minutes || 0);
      return { key, label, gave, res, total: gave + res, count: sub.length, limit };
    };
    if (range.bucket === 'hour') return hourCounts(rows).map(({ hour }) => mk(hour, `${hour}:00`, rows.filter((r) => +r.local_hour === hour), null));
    if (range.bucket === 'day') {
      return daysBetween(range.start, range.end).filter((d) => state.period !== 'week' || isWorkday(d)).map((d) => {
        const k = ymd(d);
        return { ...mk(k, state.period === 'week' ? d3.timeFormat('%a %d')(d) : String(d.getDate()), rows.filter((r) => r.local_day === k), isWorkday(d) ? LIMIT : null), weekend: !isWorkday(d), tipLabel: fDayLong(d) };
      });
    }
    if (range.bucket === 'week') {
      const out = [];
      for (let w = mondayOf(range.start); w <= range.end; w = addDays(w, 7)) {
        const a = ymd(w), b = ymd(addDays(w, 6));
        const wd = daysBetween(w, addDays(w, 6)).filter((d) => isWorkday(d) && d >= range.start && d <= range.end).length;
        out.push({ ...mk(a, fDay(w), rows.filter((r) => r.local_day >= a && r.local_day <= b), LIMIT * wd), tipLabel: `Week of ${fDay(w)}` });
      }
      return out;
    }
    return d3.range(12).map((mi) => {
      const s = new Date(range.start.getFullYear(), mi, 1), e = new Date(range.start.getFullYear(), mi + 1, 0);
      const a = ymd(s), b = ymd(e);
      const wd = daysBetween(s, e).filter(isWorkday).length;
      return { ...mk(a, fMonShort(s), rows.filter((r) => r.local_day >= a && r.local_day <= b), LIMIT * wd), tipLabel: fMonth(s) };
    });
  }

  function drawTrend(range) {
    const el = $('cTrend');
    const titles = { hour: 'Minutes lost by hour', day: 'Minutes lost per day', week: 'Minutes lost per week', month: 'Minutes lost per month' };
    setText('trendTitle', titles[range.bucket]);
    const data = trendBuckets(range);
    if (!data.some((d) => d.count)) return emptyChart(el, `No entries in this ${range.noun} yet.`);
    el.replaceChildren();
    const W = el.clientWidth || 500, H = 230, m = { t: 10, r: 8, b: 26, l: 52 };
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', titles[range.bucket] + ', stacked by gave in and resisted');
    const x = d3.scaleBand().domain(data.map((d) => d.key)).range([m.l, W - m.r]).padding(0.18);
    const ymax = d3.max(data, (d) => Math.max(d.total, d.limit || 0)) || 1;
    const y = d3.scaleLinear().domain([0, ymax]).nice().range([H - m.b, m.t]);
    const top = y.domain()[1];
    if (top >= 180) {
      const hTicks = d3.ticks(0, top / 60, 4).filter((h) => Number.isInteger(h * 2));
      svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickValues(hTicks.map((h) => h * 60)).tickFormat((v) => `${d3.format('~g')(v / 60)} h`).tickSize(-(W - m.l - m.r)))
        .call((g) => { g.select('.domain').remove(); g.selectAll('line').attr('stroke', 'var(--line)'); });
    } else gridY(svg, y, W, m, 4, (v) => `${v} min`);
    const maxLabels = Math.max(2, Math.floor((W - m.l) / 34));
    const step = Math.ceil(data.length / maxLabels);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).tickValues(data.filter((_, i) => i % step === 0).map((d) => d.key)).tickFormat((k) => data.find((d) => d.key === k).label).tickSize(0))
      .call((g) => g.select('.domain').attr('stroke', 'var(--line)'));
    const tip = tipFor(el);
    const g = svg.append('g');
    g.selectAll('rect.g').data(data).join('rect').attr('x', (d) => x(d.key)).attr('width', x.bandwidth())
      .attr('y', (d) => y(d.gave)).attr('height', (d) => y(0) - y(d.gave)).attr('fill', 'var(--gave)').attr('opacity', (d) => (d.weekend ? 0.45 : 0.9));
    g.selectAll('rect.r').data(data).join('rect').attr('x', (d) => x(d.key)).attr('width', x.bandwidth())
      .attr('y', (d) => y(d.total)).attr('height', (d) => y(d.gave) - y(d.total)).attr('fill', 'var(--res)').attr('opacity', (d) => (d.weekend ? 0.45 : 0.9));
    g.selectAll('line.lim').data(data.filter((d) => d.limit)).join('line')
      .attr('x1', (d) => x(d.key) - 2).attr('x2', (d) => x(d.key) + x.bandwidth() + 2).attr('y1', (d) => y(d.limit)).attr('y2', (d) => y(d.limit))
      .attr('stroke', 'var(--muted)').attr('stroke-width', 2).attr('stroke-dasharray', '4 2');
    g.selectAll('rect.hit').data(data).join('rect').attr('x', (d) => x(d.key)).attr('width', x.bandwidth()).attr('y', m.t).attr('height', H - m.b - m.t).attr('fill', 'transparent')
      .on('pointermove', (ev, d) => tip.show(ev, `${d.tipLabel || d.label}: ${fmtMin(d.total)} lost (${fmtMin(d.gave)} gave in), ${d.count} entries${d.limit ? `, limit ${fmtMin(d.limit)}` : ''}`))
      .on('pointerleave', () => tip.hide());
  }

  function drawTop(top) {
    const el = $('cTop');
    if (!top.length) return emptyChart(el, 'Nothing logged in this period yet.');
    el.replaceChildren();
    const rows = top.slice(0, 10);
    const W = el.clientWidth || 500, rh = 26, H = rows.length * rh + 6;
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', 'Most frequent distractions in this period');
    const labelW = Math.min(210, W * 0.42);
    const x = d3.scaleLinear().domain([0, d3.max(rows, (d) => d.count) || 1]).range([0, Math.max(40, W - labelW - 110)]);
    const tip = tipFor(el);
    const g = svg.selectAll('g.r').data(rows).join('g').attr('transform', (_, i) => `translate(0,${i * rh + 3})`);
    g.append('text').attr('y', 15).text((d) => d.distraction).attr('fill', 'var(--fg)').style('font-size', '12px')
      .each(function (d) {
        let t = d.distraction;
        while (t.length > 4 && this.getComputedTextLength() > labelW - 8) { t = t.slice(0, -2); this.textContent = t + '…'; }
      });
    g.append('rect').attr('x', labelW).attr('y', 4).attr('height', 15).attr('rx', 2).attr('width', (d) => Math.max(2, x(d.count))).attr('fill', 'var(--accent)');
    g.append('text').attr('x', (d) => labelW + Math.max(2, x(d.count)) + 6).attr('y', 16).text((d) => `${d.count} · ${fmtMin(d.minutes)} · p.${d.page ?? '–'}`);
    g.append('rect').attr('width', W).attr('height', rh).attr('fill', 'transparent')
      .on('pointermove', (ev, d) => tip.show(ev, `${d.distraction}: ${d.count} times, ${fmtMin(d.minutes)}. Focus Tonic page ${d.page ?? '–'}`))
      .on('pointerleave', () => tip.hide());
  }

  function drawHours(hours) {
    const el = $('cHours');
    if (!hours.some((h) => h.count)) return emptyChart(el, 'Nothing logged in this period yet.');
    el.replaceChildren();
    const W = el.clientWidth || 500, H = 200, m = { t: 10, r: 8, b: 26, l: 30 };
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', 'Distractions by hour of the day');
    const x = d3.scaleBand().domain(hours.map((h) => h.hour)).range([m.l, W - m.r]).padding(0.18);
    const y = d3.scaleLinear().domain([0, d3.max(hours, (h) => h.count) || 1]).nice().range([H - m.b, m.t]);
    gridY(svg, y, W, m, 3, d3.format('d'));
    const step = x.bandwidth() < 26 ? 2 : 1;
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues(hours.filter((_, i) => i % step === 0).map((h) => h.hour)).tickFormat((h) => `${h}:00`).tickSize(0))
      .call((g) => g.select('.domain').attr('stroke', 'var(--line)'));
    const tip = tipFor(el);
    svg.append('g').selectAll('rect').data(hours).join('rect').attr('x', (h) => x(h.hour)).attr('width', x.bandwidth())
      .attr('y', (h) => y(h.count)).attr('height', (h) => y(0) - y(h.count)).attr('fill', 'var(--accent2)')
      .on('pointermove', (ev, h) => tip.show(ev, `${h.hour}:00–${h.hour + 1}:00: ${h.count} entries`)).on('pointerleave', () => tip.hide());
  }

  function drawForces() {
    for (const f of ['Threat', 'Cue', 'Fog']) {
      const rows = state.rows.filter((r) => r.force === f);
      setText('f' + f, fmtInt(rows.length));
      setText('f' + f + 'M', rows.length ? fmtMin(d3.sum(rows, (r) => +r.minutes || 0)) : '');
    }
  }

  function drawHeat(range) {
    const el = $('cHeat');
    el.replaceChildren();
    const per = d3.rollup(state.rows, (v) => ({ m: d3.sum(v, (r) => +r.minutes || 0), n: v.length }), (r) => r.local_day);
    const start = mondayOf(range.start);
    const days = daysBetween(start, range.end);
    const weeks = Math.ceil(days.length / 7);
    const W = el.clientWidth || 600, m = { t: 16, l: 28, r: 4, b: 4 };
    const cell = Math.max(6, Math.min(18, Math.floor((W - m.l - m.r) / weeks) - 2));
    const H = m.t + 7 * (cell + 2) + m.b;
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', 'Calendar of minutes lost per day');
    const maxM = d3.max([...per.values()], (v) => v.m) || 1;
    const color = d3.scaleSequential(d3.interpolateOrRd).domain([0, Math.max(LIMIT * 1.5, maxM)]);
    ['Mon', 'Wed', 'Fri'].forEach((t, i) => svg.append('text').attr('x', 0).attr('y', m.t + (i * 2) * (cell + 2) + cell - 1).text(t));
    const tip = tipFor(el);
    let lastMonth = -1;
    days.forEach((d, i) => {
      const col = Math.floor(i / 7), row = (d.getDay() + 6) % 7;
      const xx = m.l + col * (cell + 2), yy = m.t + row * (cell + 2);
      if (row === 0 && d.getMonth() !== lastMonth && d.getDate() <= 7) { lastMonth = d.getMonth(); svg.append('text').attr('x', xx).attr('y', 10).text(fMonShort(d)); }
      const inRange = d >= range.start && d <= range.end;
      const v = per.get(ymd(d));
      svg.append('rect').attr('x', xx).attr('y', yy).attr('width', cell).attr('height', cell).attr('rx', 2)
        .attr('fill', !inRange ? 'transparent' : v ? color(v.m) : 'var(--line)')
        .attr('opacity', inRange ? 1 : 0)
        .on('pointermove', (ev) => { if (inRange) tip.show(ev, `${fDayLong(d)}: ${v ? `${fmtMin(v.m)} lost, ${v.n} entries` : 'no entries'}`); })
        .on('pointerleave', () => tip.hide());
    });
  }

  function drawTable() {
    const tb = $('tBody');
    tb.replaceChildren();
    const rows = state.rows.slice(0, state.tableLimit);
    setText('tableNote', state.rows.length > rows.length ? `Showing the latest ${fmtInt(rows.length)} of ${fmtInt(state.rows.length)} entries.` : `${fmtInt(state.rows.length)} entries, latest first.`);
    $('btnMore').hidden = state.rows.length <= rows.length;
    if (!rows.length) { const tr = tb.insertRow(); const td = tr.insertCell(); td.colSpan = 8; td.className = 'empty'; td.textContent = 'No entries in this period.'; return; }
    const fmtWhen = d3.timeFormat('%a %d %b, %H:%M');
    for (const r of rows) {
      const tr = tb.insertRow();
      const when = new Date(r.logged_at);
      const vals = [isNaN(when) ? r.local_day : fmtWhen(when), r.distraction, r.force, r.minutes, r.outcome, r.antidote_used ? 'Yes' : 'No', r.trigger_note || ''];
      vals.forEach((v, i) => { const td = tr.insertCell(); td.textContent = v == null ? '' : String(v); if (i === 3) td.className = 'num'; if (i === 4) td.className = v === 'resisted' ? 'good' : 'badc'; });
      const td = tr.insertCell(); td.className = 'noprint';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'del'; b.textContent = 'Delete';
      b.addEventListener('click', async () => {
        if (!window.confirm(`Delete this entry (${r.distraction}, ${r.minutes} min)? Delete only genuine mistakes.`)) return;
        b.disabled = true;
        try { await Store().remove(r.id); toast('Entry deleted.'); await load(); } catch (e) { b.disabled = false; toast('Could not delete: ' + (e.message || e)); }
      });
      td.append(b);
    }
  }

  // ---------- logging form ----------
  function setupForm() {
    const sel = $('fWhat');
    const groups = [...new Set(AD.map((a) => a.group))];
    for (const g of groups) {
      const og = document.createElement('optgroup'); og.label = g;
      for (const a of AD.filter((x) => x.group === g)) og.append(new Option(a.name, a.name));
      sel.append(og);
    }
    const chips = $('quickChips');
    for (const n of QUICK) {
      const a = AD[n - 1]; if (!a) continue;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = a.name;
      b.addEventListener('click', () => { sel.value = a.name; hint(); $('fMin').focus(); $('fMin').select(); });
      chips.append(b);
    }
    const hint = () => {
      const a = byName.get(sel.value);
      setText('hint', a ? `Force: ${a.force}. Antidote: Focus Tonic page ${a.page}. Quick dose: ${a.quick}` : 'Pick what pulled you away, or tap a quick pick.');
    };
    sel.addEventListener('change', hint);
    hint();
    $('logForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const a = byName.get(sel.value);
      if (!a) { sel.focus(); return; }
      const now = new Date();
      const row = normalise({
        logged_at: now.toISOString(), local_day: ymd(now), local_hour: now.getHours(), distraction: a.name,
        minutes: $('fMin').value, outcome: (document.querySelector('input[name=outcome]:checked') || {}).value,
        trigger_note: $('fTrig').value, antidote_used: $('fAnti').checked,
      });
      if (!row) { toast('Minutes must be between 0 and 600.'); return; }
      const btn = $('btnLog'); btn.disabled = true;
      try {
        await Store().insert([row]);
        toast(`Logged. Quick dose: ${a.quick}` + (state.period === 'week' && !isWorkday(now) ? ' (Weekend entries show in the Day, Month, 6-month and Year views.)' : ''));
        $('fTrig').value = ''; $('fAnti').checked = false; $('fMin').value = '5';
        state.anchor = new Date();
        await load();
      } catch (err) { toast('Not saved: ' + (err.message || err)); }
      finally { btn.disabled = false; }
    });
  }

  // ---------- period controls ----------
  function setupPeriods() {
    document.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => {
      state.period = b.dataset.period;
      document.querySelectorAll('[data-period]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      try { localStorage.setItem('hdt.period', state.period); } catch { /* ignore */ }
      load();
    }));
    $('btnPrev').addEventListener('click', () => { state.anchor = shiftAnchor(state.period, state.anchor, -1); load(); });
    $('btnNext').addEventListener('click', () => { state.anchor = shiftAnchor(state.period, state.anchor, 1); load(); });
    $('btnToday').addEventListener('click', () => { state.anchor = new Date(); load(); });
    let saved = null;
    try { saved = localStorage.getItem('hdt.period'); } catch { /* ignore */ }
    if (saved && document.querySelector(`[data-period="${saved}"]`)) {
      state.period = saved;
      document.querySelectorAll('[data-period]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.period === saved)));
    }
    let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (!state.loading) render(periodRange(state.period, state.anchor), periodRange(state.period, shiftAnchor(state.period, state.anchor, -1))); }, 200); });
  }

  // ---------- CSV export / import ----------
  function setupMore() { $('btnMore').addEventListener('click', () => { state.tableLimit += 50; drawTable(); }); }

  function setupCsv() {
    $('btnExport').addEventListener('click', async () => {
      try {
        const rows = await Store().range('1900-01-01', '2999-12-31');
        const csv = d3.csvFormat(rows.map((r) => Object.fromEntries(COLS.map((c) => [c, r[c]]))), COLS);
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        const a = document.createElement('a'); a.href = url; a.download = `distractions-${ymd(new Date())}.csv`;
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast(`Exported ${fmtInt(rows.length)} entries.`);
      } catch (e) { toast('Export failed: ' + (e.message || e)); }
    });
    $('fileImport').addEventListener('change', async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!f) return;
      try {
        const parsed = d3.csvParse(await f.text());
        const good = parsed.map(normalise).filter(Boolean);
        const bad = parsed.length - good.length;
        if (!good.length) { toast('No valid rows found in that file.'); return; }
        if (!window.confirm(`Import ${good.length} entries${bad ? ` (${bad} invalid rows will be skipped)` : ''}?`)) return;
        await Store().insert(good);
        toast(`Imported ${good.length} entries.`);
        await load();
      } catch (e) { toast('Import failed: ' + (e.message || e)); }
    });
    $('btnUploadLocal').addEventListener('click', async () => {
      const rows = Local.all().map(normalise).filter(Boolean);
      if (!rows.length) return;
      if (!window.confirm(`Copy ${rows.length} local entries to your cloud account? They will then be removed from this browser.`)) return;
      try { await Cloud.insert(rows); Local.write([]); toast(`Copied ${rows.length} entries to the cloud.`); await load(); }
      catch (e) { toast('Copy failed: ' + (e.message || e)); }
    });
  }

  // ---------- auth (cloud mode) ----------
  function showApp() { $('authView').hidden = true; $('appView').hidden = false; }
  function showAuth() { $('appView').hidden = true; $('authView').hidden = false; }

  async function startCloud() {
    if (!window.supabase || !window.supabase.createClient || !window.HDT_startCloud) {
      $('modeBanner').hidden = false;
      $('modeBanner').textContent = 'Could not load the Supabase library. Check your internet connection. Running in local mode for now.';
      useCloud = false;
      return startLocal(true);
    }
    await window.HDT_startCloud({
      cfg: CFG, $, setText, showApp, showAuth, load,
      setClient: (c) => { sb = c; },
      getUser: () => currentUser, setUser: (u) => { currentUser = u; },
    });
  }

  function startLocal(fallback) {
    if (!fallback) {
      $('modeBanner').hidden = false;
      $('modeBanner').textContent = 'Local mode: entries are saved only in this browser. To sync across devices and keep a safe copy, connect a free Supabase database (see TRACKER-README.md in the repository). Use Export CSV for backups.';
    }
    showApp();
    load();
  }

  // ---------- start ----------
  setText('limitLabel', String(LIMIT));
  setupForm();
  setupPeriods();
  setupCsv();
  setupMore();
  if (CLOUD) startCloud(); else startLocal(false);
})();

/* PDF export for Coverage vs target, Enumerators and Errors & review.
   Every PDF states the filters that were active, so a shared copy can be read without the dashboard. */
const PDFX = (() => {
  const NAVY = [20, 42, 70], TEAL = [31, 135, 125], GREY = [110, 122, 138], LIGHT = [243, 246, 249]
  const OK = [207, 232, 214], PART = [255, 241, 214], NONE = [248, 227, 227]
  const RED = [185, 77, 77], AMBER = [200, 140, 30]
  const M = 12 // page margin, mm

  // jsPDF's built-in fonts only know Western European characters: drop anything else instead of printing junk
  const clean = s => String(s ?? '').replace(/&amp;/g, '&').replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\n]/g, '')
  const fd = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-'
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

  let loading
  const load = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load ' + src)); document.head.appendChild(s) })
  const lib = () => loading || (loading = (async () => {
    if (!window.jspdf) await load('/static/vendor/jspdf.umd.min.js')
    if (!window.jspdf.jsPDF.API.autoTable) await load('/static/vendor/jspdf.plugin.autotable.min.js')
    return window.jspdf.jsPDF
  })().catch(e => { loading = null; throw e }))

  const sel = id => { const el = document.getElementById(id); return el && el.value ? el.selectedOptions[0].textContent.trim() : '' }

  /** Filters currently applied, as [label, value] pairs; `extra` carries the view's own filters. */
  function filters(extra = []) {
    const round = { main: 'Main study', pilot: 'Pilot only', all: 'Main study + pilot' }[S.f.cohort] || 'Main study (default for field tracking)'
    return [['Region', sel('f-region') || 'All'], ['Local government', sel('f-lg') || 'All'], ['Respondent group', sel('f-grp') || 'All'], ['Study round', round], ...extra.filter(e => e[1])]
  }
  const filtered = extra => filters(extra).some(([l, v]) => !['Study round'].includes(l) && !/^All$|^Any$/.test(v))

  function start(title, subtitle, extra) {
    const { jsPDF } = window.jspdf
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' }); doc.__title = title; doc.__filters = filters(extra).map(([l, v]) => `${l}: ${v}`).join('  |  ')
    const W = doc.internal.pageSize.getWidth()
    doc.setFillColor(...NAVY); doc.rect(0, 0, W, 22, 'F')
    doc.setFillColor(...TEAL); doc.rect(0, 22, W, 1.2, 'F')
    doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.text(clean(title), M, 11)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.text('Trade Order Implementation Study  |  Uganda  |  SDLG / VNG International', M, 17.5)
    const c = S.cfg || {}
    doc.setFontSize(8.5); doc.text(`Generated ${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`, W - M, 11, { align: 'right' })
    doc.text(`Data synced ${c.last_sync ? new Date(c.last_sync).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never'}`, W - M, 17.5, { align: 'right' })
    let y = 30
    if (subtitle) { doc.setTextColor(...GREY); doc.setFontSize(9.5); const t = doc.splitTextToSize(clean(subtitle), W - 2 * M); doc.text(t, M, y); y += t.length * 4.4 + 1 }
    // filter box
    const f = filters(extra), isF = filtered(extra)
    doc.setFontSize(8.5)
    // lay the filters out as whole "Label: value" items, wrapping between items, never inside one
    const x0 = M + 34, maxX = W - M - 3, gapX = 7, lineH = 4.6
    const items = f.map(([l, v]) => [clean(l) + ': ', clean(v)])
    doc.setFont('helvetica', 'bold'); const wl = items.map(([l]) => doc.getTextWidth(l))
    doc.setFont('helvetica', 'normal'); const wv = items.map(([, v]) => doc.getTextWidth(v))
    const pos = []; let cx = x0, row = 0
    items.forEach((it, i) => { const w = wl[i] + wv[i]; if (cx > x0 && cx + w > maxX) { row++; cx = x0 } pos.push([cx, row]); cx += w + gapX })
    const h = Math.max(9, (row + 1) * lineH + 4.4)
    doc.setFillColor(...(isF ? [255, 244, 220] : LIGHT)); doc.setDrawColor(...(isF ? [240, 210, 143] : [220, 226, 232])); doc.roundedRect(M, y, W - 2 * M, h, 1.5, 1.5, 'FD')
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...NAVY); doc.text(isF ? 'FILTERED VIEW' : 'ALL DATA', M + 3, y + 5.6)
    items.forEach(([l, v], i) => { const [px, r] = pos[i], py = y + 5.6 + r * lineH; doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREY); doc.text(l, px, py); doc.setFont('helvetica', 'normal'); doc.setTextColor(30); doc.text(v, px + wl[i], py) })
    return { doc, y: y + h + 5, W }
  }

  function kpis(ctx, items) {
    const { doc, W } = ctx, n = items.length, gap = 3, w = (W - 2 * M - gap * (n - 1)) / n, h = 20
    items.forEach(([v, l, s, tone], i) => {
      const x = M + i * (w + gap), col = tone === 'bad' ? RED : tone === 'warn' ? AMBER : tone === 'good' ? TEAL : NAVY
      doc.setFillColor(255); doc.setDrawColor(215, 222, 230); doc.roundedRect(x, ctx.y, w, h, 1.5, 1.5, 'FD')
      doc.setFillColor(...col); doc.rect(x, ctx.y + 1.5, 1.2, h - 3, 'F')
      doc.setTextColor(...col); doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text(clean(v), x + 4, ctx.y + 8)
      doc.setTextColor(40); doc.setFontSize(7.5); doc.text(doc.splitTextToSize(clean(l), w - 6).slice(0, 2), x + 4, ctx.y + 12.5)
      if (s) { doc.setFont('helvetica', 'normal'); doc.setTextColor(...GREY); doc.setFontSize(6.8); doc.text(doc.splitTextToSize(clean(s), w - 6).slice(0, 1), x + 4, ctx.y + 18) }
    })
    ctx.y += h + 6
  }

  function heading(ctx, text, note) {
    const { doc } = ctx
    if (ctx.y > 175) { doc.addPage(); ctx.y = 16 }
    doc.setTextColor(...NAVY); doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.text(clean(text), M, ctx.y)
    if (note) { doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GREY); doc.text(clean(note), M, ctx.y + 4.5); ctx.y += 4.5 }
    ctx.y += 3
  }

  function table(ctx, opts) {
    ctx.doc.autoTable({
      startY: ctx.y, margin: { left: M, right: M, top: 16, bottom: 14 },
      theme: 'grid', styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.8, lineColor: [220, 226, 232], lineWidth: 0.15, textColor: 30, valign: 'middle', overflow: 'linebreak' },
      headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold', halign: 'left' }, alternateRowStyles: { fillColor: [250, 251, 252] },
      rowPageBreak: 'avoid', ...opts,
    })
    ctx.y = ctx.doc.lastAutoTable.finalY + 7
  }

  function finish(ctx, name) {
    const { doc, W } = ctx, H = doc.internal.pageSize.getHeight(), n = doc.getNumberOfPages()
    for (let i = 1; i <= n; i++) {
      doc.setPage(i)
      if (i > 1) { doc.setFillColor(...NAVY); doc.rect(0, 0, W, 8, 'F'); doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.text(clean(doc.__title || ''), M, 5.4); doc.setFont('helvetica', 'normal'); doc.setFontSize(7); const ft = doc.splitTextToSize(clean(doc.__filters || ''), W - 2 * M - 60)[0]; doc.text(ft, W - M, 5.4, { align: 'right' }) }
      doc.setDrawColor(215, 222, 230); doc.line(M, H - 10, W - M, H - 10)
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...GREY)
      doc.text('Trade Order Implementation Study - field data tracking. Contains interview metadata: share only with the study team.', M, H - 6)
      doc.text(`Page ${i} of ${n}`, W - M, H - 6, { align: 'right' })
    }
    doc.save(name)
  }

  const fname = (base, extra = []) => [base, slug(sel('f-region')), slug(sel('f-lg')), slug(sel('f-grp')).slice(0, 18), ...extra.map(slug), new Date().toISOString().slice(0, 10)].filter(Boolean).join('_') + '.pdf'

  async function run(btn, fn) {
    const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Preparing PDF'
    try { await lib(); fn(); toast('PDF downloaded') } catch (e) { console.error(e); toast('PDF failed: ' + e.message) } finally { btn.disabled = false; btn.innerHTML = old }
  }

  // ------------------------------------------------------------------ Coverage vs target
  function coverage() {
    const st = VIEWS.coverage.state; if (!st) throw new Error('Open the tab first')
    const { c, rows, per } = st
    const a4 = c.per_form.find(p => p.code === 'A4'), oneLg = !!S.f.lg
    const got = code => rows.reduce((a, r) => a + Math.min(r.cells[code]?.n || 0, r.cells[code]?.target || 0), 0)
    const sum = per.map(x => { const t = rows.reduce((a, r) => a + (r.cells[x.code]?.target || 0), 0), g = got(x.code); return { code: x.code, label: x.label, t, g, lgs: rows.filter(r => (r.cells[x.code]?.n || 0) >= (r.cells[x.code]?.target || 1)).length } })
    if (!oneLg && a4) sum.push({ code: 'A4', label: a4.label, t: a4.target, g: a4.got, lgs: null })
    const T = sum.reduce((a, s) => a + s.t, 0), G = sum.reduce((a, s) => a + s.g, 0)
    const ctx = start('Coverage vs target', 'Interviews collected against the target for each form and local government. Declined interviews are not counted; a local government is capped at its target for a form when totals are added up, so extra interviews are shown as +n but not counted.')
    kpis(ctx, [[`${G} / ${T}`, 'Forms toward target', `${T ? Math.round(100 * G / T) : 0}% complete`, 'good'], ...sum.map(s => [`${s.g} / ${s.t}`, s.code + ' ' + (s.label.split(':').pop().trim()), s.lgs != null ? `${s.lgs}/${rows.length} LGs at target` : 'national total', s.g >= s.t ? 'good' : 'warn'])].slice(0, 8))
    heading(ctx, 'Progress by form')
    table(ctx, {
      head: [['Form', 'Who is interviewed', 'Target', 'Collected', 'Still needed', 'Progress', 'LGs at target']],
      body: sum.map(s => [s.code, clean(s.label), s.t, s.g, Math.max(0, s.t - s.g), `${s.t ? Math.round(100 * s.g / s.t) : 0}%`, s.lgs != null ? `${s.lgs} of ${rows.length}` : 'n/a']),
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 14 }, 2: { halign: 'right' }, 3: { halign: 'right', fontStyle: 'bold' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' }, 6: { halign: 'right' } },
      didParseCell: d => { if (d.section === 'body' && d.column.index === 5) { const p = parseInt(d.cell.raw); d.cell.styles.fillColor = p >= 100 ? OK : p > 0 ? PART : NONE } },
    })
    if (ctx.y + 24 + (rows.length + 1) * 7.4 > 198) { ctx.doc.addPage(); ctx.y = 16 }
    heading(ctx, 'By local government', 'Each cell shows collected / target. Green = target met, amber = some collected, red = nothing yet.')
    const body = rows.map(r => [clean(r.label), clean(regName(r.region)), ...per.map(x => { const n = r.cells[x.code]?.n || 0, t = r.cells[x.code]?.target || x.per_lg; return `${n} / ${t}${n > t ? ` (+${n - t})` : ''}` }), `${Math.round(r.pct * 100)}%`, fd(r.last) + (r.declined ? `\n${r.declined} declined` : '')])
    const tot = ['TOTAL', '', ...per.map(x => { const s = sum.find(z => z.code === x.code); return `${s.g} / ${s.t}` }), `${Math.round(100 * sum.filter(s => s.code !== 'A4').reduce((a, s) => a + s.g, 0) / (sum.filter(s => s.code !== 'A4').reduce((a, s) => a + s.t, 0) || 1))}%`, '']
    table(ctx, {
      head: [['Local government', 'Region', ...per.map(x => `${x.code}\n${x.short}`), 'Progress', 'Last data']], body: [...body, tot],
      columnStyles: Object.fromEntries([...per.map((_, i) => [i + 2, { halign: 'center', cellWidth: 24 }]), [per.length + 2, { halign: 'center', cellWidth: 20, fontStyle: 'bold' }]]),
      didParseCell: d => {
        if (d.section !== 'body') return
        const last = d.row.index === body.length
        if (last) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.fillColor = [225, 232, 240] }
        const k = d.column.index - 2
        if (k >= 0 && k < per.length) { const [n, t] = String(d.cell.raw).replace(/\s*\(\+\d+\)/, '').split(' / ').map(Number); if (!last || true) d.cell.styles.fillColor = n >= t ? OK : n > 0 ? PART : NONE; if (last) d.cell.styles.fontStyle = 'bold' }
        if (d.column.index === 0 && !last) d.cell.styles.fontStyle = 'bold'
      },
    })
    finish(ctx, fname('coverage_vs_target'))
  }

  // ------------------------------------------------------------------ Enumerators
  function enumerators() {
    const st = VIEWS.enumerators.state; if (!st) throw new Error('Open the tab first')
    const { r, rows, q, bad } = st
    const sum = a => a.reduce((x, y) => x + y, 0), n = sum(rows.map(x => x.n)), hi = sum(rows.map(x => x.high)), badId = rows.filter(x => !x.valid_id).length
    const ctx = start('Enumerator performance', 'One line per enumerator ID. IDs are normalised (2, 002 and TAB-002 are the same person). An ID that is a name, a long number or random keys cannot be traced to a person and is marked "ID not usable".',
      [['Search', q], ['Only IDs with problems', bad ? 'Yes' : '']])
    kpis(ctx, [[rows.length, 'Enumerator IDs listed', `${r.rows.length} in total`], [n, 'Submissions by these IDs', ''], [badId, 'IDs not usable', 'cannot be traced to a person', badId ? 'bad' : 'good'], [hi, 'Serious errors', 'across these IDs', hi ? 'bad' : 'good'],
      [`${sum(rows.map(x => x.audio_uploaded))} / ${sum(rows.map(x => x.audio_expected))}`, 'Recordings uploaded', 'of those expected', sum(rows.map(x => x.audio_expected - x.audio_uploaded)) ? 'warn' : 'good']])
    const FORMS = ['A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B2']
    heading(ctx, `Enumerators (${rows.length})`, 'Sorted as on the dashboard. Red = serious errors or unusable ID.')
    table(ctx, {
      head: [['Enumerator ID', 'Subs', 'Forms', 'Where', 'Active', 'Median\nsession', 'Avg\nwords', 'Audio\nup / exp', 'GPS', 'Serious\nerrors', 'Main issues']],
      body: rows.map(x => [clean(x.key) + (x.valid_id ? '' : '\nID not usable') + (x.raw.length > 1 || x.raw[0] !== x.key ? `\ntyped as ${x.raw.join(', ')}` : ''), x.n + (x.declined ? `\n+${x.declined} declined` : ''), FORMS.filter(f => x.forms[f]).map(f => `${f} x${x.forms[f]}`).join(', '),
        clean(x.lgs.slice(0, 3).map(lgName).join(', ') + (x.lgs.length > 3 ? ` +${x.lgs.length - 3}` : '') || 'no LG'), fd(x.first) + (x.last !== x.first ? `\nto ${fd(x.last)}` : '') + `\n${x.days} day${x.days === 1 ? '' : 's'}`,
        x.median_min != null ? x.median_min + ' min' : '-', x.avg_words, `${x.audio_uploaded} / ${x.audio_expected}`, x.gps_pct != null ? Math.round(x.gps_pct * 100) + '%' : '-', x.high + (x.rechecks ? `\n${x.rechecks} re-check` : ''),
        clean(Object.entries(x.flags).sort((a, b) => b[1] - a[1]).map(e => `${FI(e[0]).label} (${e[1]})`).join('\n'))]),
      styles: { fontSize: 7.5, cellPadding: 1.6 },
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 44 }, 1: { halign: 'center', cellWidth: 16 }, 2: { cellWidth: 26 }, 3: { cellWidth: 34 }, 4: { cellWidth: 26 }, 5: { halign: 'right', cellWidth: 16 }, 6: { halign: 'right', cellWidth: 13 }, 7: { halign: 'center', cellWidth: 17 }, 8: { halign: 'right', cellWidth: 12 }, 9: { halign: 'center', cellWidth: 17 } },
      didParseCell: d => {
        if (d.section !== 'body') return
        const x = rows[d.row.index]
        if (d.column.index === 9) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.textColor = x.high ? RED : TEAL }
        if (d.column.index === 0 && !x.valid_id) d.cell.styles.textColor = RED
        if (d.column.index === 7 && x.audio_uploaded < x.audio_expected) d.cell.styles.textColor = RED
      },
    })
    finish(ctx, fname('enumerators', [q, bad ? 'problems-only' : '']))
  }

  // ------------------------------------------------------------------ Errors & review
  function errors() {
    const st = VIEWS.errors.state; if (!st) throw new Error('Open the tab first')
    const { q, shown, sel: fs } = st
    const rank = { high: 3, med: 2, low: 1 }, SEV = { high: 'Serious', med: 'Medium', low: 'Low' }
    const top = f => f.fl.reduce((m, x) => Math.max(m, rank[x.sev] || 0), 0)
    const byCheck = {}
    shown.forEach(f => f.fl.forEach(x => { const o = byCheck[x.k] || (byCheck[x.k] = { n: 0, sev: x.sev }); o.n++; if (rank[x.sev] > rank[o.sev]) o.sev = x.sev }))
    const checks = Object.entries(byCheck).sort((a, b) => b[1].n - a[1].n)
    const serious = shown.filter(f => top(f) === 3).length
    const ctx = start('Errors & review queue', 'Records that failed one or more automatic data-quality checks. The last column is left blank for the follow-up action agreed with the field team.',
      [['Type', fs.g], ['Check', fs.k], ['Severity', fs.s], ['Status', fs.st], ['Search', fs.t]])
    kpis(ctx, [[shown.length, 'Records in this list', `${q.total} submissions in total`, shown.length ? 'warn' : 'good'], [serious, 'With a serious error', 'fix or confirm before analysis', serious ? 'bad' : 'good'],
      [pct(q.clean_pct), 'Clean records overall', `${q.clean} of ${q.total} have no open serious error`, 'good'], [checks.length, 'Different checks triggered', 'in this list', '']])
    if (!shown.length) { heading(ctx, 'Nothing to review with these filters'); return finish(ctx, fname('errors_review')) }
    heading(ctx, 'What is going wrong', 'Number of records in this list per check, most frequent first, with what to do about it.')
    table(ctx, {
      head: [['Check', 'Type', 'Severity', 'Records', 'What to do']], body: checks.map(([k, o]) => [clean(FI(k).label), FGROUP[FI(k).group] || FI(k).group, SEV[o.sev] || o.sev, o.n, clean(FI(k).hint)]),
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 62 }, 1: { cellWidth: 28 }, 2: { cellWidth: 20 }, 3: { halign: 'right', cellWidth: 18 } },
      didParseCell: d => { if (d.section === 'body' && d.column.index === 2) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.textColor = d.cell.raw === 'Serious' ? RED : d.cell.raw === 'Medium' ? AMBER : GREY } },
    })
    heading(ctx, `Records to review (${shown.length})`, 'Most serious first.')
    table(ctx, {
      head: [['ID', 'Form', 'Where', 'Enumerator', 'Date', 'Severity', 'What is wrong', 'Status', 'Follow-up action']],
      body: shown.map(f => [f.id, f.form, clean(f.label), clean((f.enumerator || '-') + (f.ekey && f.ekey !== f.enumerator ? `\n(${f.ekey})` : '')), fd(f.date), SEV[['', 'low', 'med', 'high'][top(f)]] || '-',
        clean(f.fl.map(x => `${FI(x.k).label}: ${x.msg}`).join('\n') || 'no open checks') + (f.note ? `\nNote: ${clean(f.note)}` : ''), ST[f.status]?.[0] || f.status, '']),
      styles: { fontSize: 7.5, cellPadding: 1.7, minCellHeight: 9 },
      columnStyles: { 0: { cellWidth: 24 }, 1: { cellWidth: 11, halign: 'center' }, 2: { cellWidth: 28, fontStyle: 'bold' }, 3: { cellWidth: 22 }, 4: { cellWidth: 21 }, 5: { cellWidth: 16, halign: 'center', fontStyle: 'bold' }, 7: { cellWidth: 19 }, 8: { cellWidth: 34 } },
      didParseCell: d => { if (d.section === 'body' && d.column.index === 5) { const s = d.cell.raw; d.cell.styles.textColor = 255; d.cell.styles.fillColor = s === 'Serious' ? RED : s === 'Medium' ? AMBER : GREY } },
    })
    finish(ctx, fname('errors_review', [fs.st, fs.g, fs.k]))
  }

  return { coverage, enumerators, errors, run }
})()

/** Button used in each view's toolbar: <button data-pdf="coverage"> */
function wirePdf(v) {
  v.querySelectorAll('[data-pdf]').forEach(b => b.onclick = () => PDFX.run(b, PDFX[b.dataset.pdf]))
}
const pdfBtn = k => `<button class="ghost sm" type="button" data-pdf="${k}" title="Download this view as a PDF, with the current filters"><i class="fa-solid fa-file-pdf"></i> Export PDF</button>`

export const page = () => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Trade Order Study | Qualitative Evidence Dashboard</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='7' fill='%23142a46'/><path d='M7 22V10m6 12V14m6 8V8m6 14V16' stroke='%231f877d' stroke-width='3' stroke-linecap='round'/></svg>">
<link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css">
<link href="/static/style.css" rel="stylesheet">
</head>
<body>
<header id="topbar">
  <div class="brand"><i class="fa-solid fa-chart-column"></i>
    <div><h1>Trade Order Implementation Study</h1><p>Field data tracking &middot; transcription &middot; qualitative evidence &middot; SDLG / VNG International</p></div></div>
  <div id="sync-info" class="sync-info"></div>
</header>
<nav id="filters">
  <label>Region <select id="f-region"><option value="">All</option></select></label>
  <label>Local government <select id="f-lg"><option value="">All</option></select></label>
  <label>Respondent group <select id="f-grp"><option value="">All</option><option value="lg_official">LG officials (A1)</option><option value="lg_political_enforcement">Town Clerk, Mayor, Police (A2)</option><option value="street_vendor_not_relocated">Vendors not relocated (A3)</option><option value="national">National stakeholders (A4)</option><option value="market_administrator">Market administrators (A5)</option><option value="fgd_informal_traders">FGD 1: informal vendors (B1)</option><option value="fgd_formal_traders">FGD 2: formal traders (B2)</option></select></label>
  <label>Study round <select id="f-cohort"><option value="">Automatic (by tab)</option><option value="main">Main study (combined form)</option><option value="pilot">Pilot only</option><option value="all">Main + pilot</option></select></label>
  <button id="btn-reset" class="ghost"><i class="fa-solid fa-rotate-left"></i> Reset</button>
</nav>
<nav id="tabs"></nav>
<main id="view"><div class="loading">Loading&hellip;</div></main>
<aside id="drawer" class="hidden"><div class="drawer-inner"><button id="drawer-close" class="ghost close"><i class="fa-solid fa-xmark"></i></button><div id="drawer-body"></div></div></aside>
<div id="toast" class="hidden"></div>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js"></script>
<script src="/static/app.js"></script>
<script src="/static/pdf.js"></script>
<script src="/static/field.js"></script>
<script src="/static/transcribe.js"></script>
<script src="/static/report.js"></script>
</body></html>`

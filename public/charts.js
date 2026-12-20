'use strict';

// Worklog glue over KitViz.bars (vendor/kit/kit-viz.js): the data shaping, the bucket kind,
// the cross-filter and the labels. The drawing, the fold, the legend and the keyboard are the kit's.

let chartHandle = null;

// The bucket size the chart is currently drawn at, read from the pressed control
// so charts.js does not need its own copy of app.js state.
function currentBucket() {
  const active = document.querySelector('#bucket-switch button[aria-pressed="true"]');
  return active ? active.dataset.bucket : 'day';
}

function chartFmtDur(secs) {
  const h = secs / 3600;
  return h >= 10 ? Math.round(h) + 'h' : (Math.round(h * 10) / 10) + 'h';
}

function bucketLabel(b) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(b)) return b.slice(5); // MM-DD
  if (b.includes('W')) return b.slice(5);               // W27
  return b;                                             // YYYY-MM
}

function isWeekendDay(b) {
  const wd = new Date(b + 'T00:00:00').getDay();
  return wd === 0 || wd === 6;
}

function chartOptions(container, legendEl) {
  const bucketKind = currentBucket();
  const todayDate = isoDate(new Date());
  const todayKey = bucketKind === 'week' ? isoWeekKey(todayDate)
    : bucketKind === 'month' ? todayDate.slice(0, 7)
    : todayDate;
  return {
    legend: legendEl,
    bucket: bucketKind,
    fmt: fmtDur,
    fmtShort: chartFmtDur,
    labelOf: bucketLabel,
    isWeekend: bucketKind === 'day' ? isWeekendDay : null,
    todayKey,
    title: 'Time per project',
    itemsName: 'projects',
    hint: 'activate to filter the work log to this project and bucket',
    tipHint: 'click to filter the work log',
    // "Other" opens itself in the kit; a real project narrows the work log to that bucket.
    onActivate({ series, bucket }) {
      if (typeof setCrossFilter === 'function') {
        setCrossFilter({ projectId: series.id, projectName: series.name, bucket: currentBucket(), bucketKey: bucket });
      }
    },
    announce(msg) { if (typeof announce === 'function') announce(msg); },
  };
}

function renderChart(container, legendEl, data) {
  const opts = chartOptions(container, legendEl);
  if (chartHandle && chartHandle.el === container) chartHandle.update(data, true, opts);
  else chartHandle = KitViz.bars(container, data, { ...opts, rise: true });
}

function repaint() {
  if (chartHandle) chartHandle.repaint();
}

function escHtml(s) {
  return KitViz.esc(s);
}

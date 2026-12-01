// All lanes read the same CAN history and use the same end timestamp.
function createPitCharts(history, gapMs) {
    const signals = [
        ['rpm', '回転数', 'rpm', '#ff8f88', '走行', 15000],
        ['kph', '車速', 'km/h', '#6fcbff', '走行', 100],
        ['water_temp', '水温', '°C', '#6abefa', '温度', 120],
        ['oil_temp', '油温', '°C', '#f4a475', '温度', 120],
        ['air_temp', '吸気温', '°C', '#dc91de', '温度', 120],
        ['oil_p', '油圧', 'kPa', '#f2c463', '圧力', 600],
        ['fuel_p', '燃圧', 'kPa', '#81dabb', '圧力', 600],
        ['map_kpa', '吸気管圧力', 'kPa', '#cb95ee', '圧力', 600],
        ['tps', 'スロットル開度', '%', '#88d5c6', 'スロットル', 100],
        ['gear', 'ギア', '段', '#bca3fd', 'ギア', 6],
        ['lambda', 'ラムダ', 'λ', '#e79ac7', 'ラムダ', 2],
        ['volts', '電圧', 'V', '#f0cd7b', '電圧', 16],
        ['injection_ms', '噴射時間', 'ms', '#9abbef', '噴射時間', 10],
        ['advance', '点火時期', '°', '#c7a9e9', '点火時期', 40],
        ['calc_fuel_gs', '燃料質量流量', 'g/s', '#edae97', '質量流量', 5],
        ['calc_fuel_lph', '燃料流量（計算）', 'L/h', '#8ed698', '体積流量', 20],
        ['fuel_lph', '燃料流量（受信）', 'L/h', '#71b9fb', '体積流量', 20],
        ['total_fuel_l', '総燃料消費', 'L', '#f1be7c', '燃料消費', 5],
        ['total_fuel_l_v2', '総燃料消費 V2', 'L', '#95b7ec', '燃料消費', 5],
        ['crank_errors', 'クランクエラー', '回', '#f88f91', 'エラー', 5],
        ['cam_errors', 'カムエラー', '回', '#b0a1f4', 'エラー', 5]
    ].map(([key, label, unit, color, lane, max]) => ({key, label, unit, color, lane, max}));
    const range = document.getElementById('graphRange');
    const stack = document.getElementById('chartStack');
    const list = document.getElementById('signalList');
    const preference = 'ofrac-plot-signals-v1';
    let selected = new Set(signals.slice(0, 8).map(s => s.key));
    try {
        const saved = JSON.parse(localStorage.getItem(preference));
        if (Array.isArray(saved)) selected = new Set(saved.filter(key => signals.some(s => s.key === key)));
    } catch { /* Start with the default selection when preferences are unavailable. */ }

    let lanes = [];
    let cursor = null;
    const ticks = { color: '#aab2bf', font: { size: 11 }, maxTicksLimit: 4, padding: 3 };
    const grid = { color: '#2a3038', drawTicks: false };
    const cursorPlugin = {
        id: 'sharedCursor',
        afterDraw(chart) {
            if (cursor === null) return;
            const {ctx, chartArea: area} = chart;
            const x = chart.scales.x.getPixelForValue(cursor);
            ctx.save();
            ctx.strokeStyle = '#f5cc5c';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, area.top);
            ctx.lineTo(x, area.bottom);
            ctx.stroke();
            ctx.restore();
        }
    };

    function makeLane(parent, members, compact, showTime) {
        const container = document.createElement('section');
        container.className = 'trace-lane';
        container.setAttribute('aria-label', members[0].lane);
        const legend = document.createElement('div');
        legend.className = 'trace-legend';
        const labels = members.map(signal => {
            const label = document.createElement('span');
            label.style.color = signal.color;
            legend.append(label);
            return label;
        });
        const wrap = document.createElement('div');
        wrap.className = 'trace-wrap';
        const canvas = document.createElement('canvas');
        wrap.append(canvas);
        container.append(legend, wrap);
        parent.append(container);

        const units = [...new Set(members.map(s => s.unit))];
        const scales = {
            x: { type: 'linear', min: -Number(range.value), max: 0, grid,
                ticks: { ...ticks, display: showTime, count: compact ? 3 : 7,
                    maxTicksLimit: compact ? 3 : 7, callback: v => Math.round(v) + ' s' } }
        };
        units.forEach((unit, i) => {
            const first = members.find(s => s.unit === unit);
            scales['y' + i] = {
                axis: 'y', type: 'linear', position: i === 0 ? 'left' : 'right',
                beginAtZero: true, suggestedMax: first.max,
                afterFit: axis => { axis.width = compact ? 42 : 67; },
                grid: i === 0 ? grid : { display: false },
                ticks: { ...ticks, color: units.length > 1 ? first.color : ticks.color,
                    callback: v => {
                        if (compact) return Math.abs(v) >= 1000 ? v / 1000 + 'k' : v;
                        return units.length > 1 ? v + ' ' + unit : v;
                    } }
            };
        });
        const chart = new Chart(canvas, {
            type: 'line',
            data: { datasets: members.map(signal => ({
                label: signal.label, yAxisID: 'y' + units.indexOf(signal.unit), data: [],
                borderColor: signal.color, pointBackgroundColor: signal.color, borderWidth: 1.4,
                tension: 0, fill: false, spanGaps: false, pointRadius: 0
            })) },
            options: {
                parsing: false, animation: false, responsive: true, maintainAspectRatio: false,
                events: [], scales, layout: { padding: { right: !compact && units.length === 1 ? 67 : 0 } },
                plugins: { legend: { display: false }, tooltip: { enabled: false } }
            },
            plugins: compact ? [] : [cursorPlugin]
        });
        if (!compact) {
            canvas.addEventListener('pointermove', event => {
                const x = event.offsetX;
                cursor = x < chart.chartArea.left || x > chart.chartArea.right ? null : chart.scales.x.getValueForPixel(x);
                redrawCursor();
            });
            canvas.addEventListener('pointerleave', () => { cursor = null; redrawCursor(); });
        }
        return {chart, members, labels, compact};
    }

    function legendValue(points, position) {
        if (!points.length) return null;
        if (position === null) return points.at(-1).y;
        let low = 0, high = points.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (points[mid].x < position) low = mid + 1;
            else high = mid;
        }
        const before = points[low - 1], after = points[low];
        const nearest = !before || (after && after.x - position < position - before.x) ? after : before;
        return nearest && Math.abs(nearest.x - position) <= gapMs / 1000 ? nearest.y : null;
    }
    function updateLegend(lane) {
        lane.members.forEach((signal, i) => {
            const value = legendValue(lane.chart.data.datasets[i].data, lane.compact ? null : cursor);
            const label = signal.label + '  ' + (value === null ? '—' : Number(value.toFixed(3))) + ' ' + signal.unit;
            if (lane.labels[i].textContent !== label) lane.labels[i].textContent = label;
        });
    }
    function redrawCursor() {
        for (const lane of lanes) { updateLegend(lane); lane.chart.draw(); }
    }
    const summaries = ['走行', '温度', '圧力'].map(name => makeLane(
        document.getElementById('summaryCharts'), signals.filter(s => s.lane === name), true, true
    ));
    function draw() {
        const end = Date.now();
        const seconds = Number(range.value);
        const windowData = new Map();
        for (const lane of [...summaries, ...lanes]) {
            const chart = lane.chart;
            chart.options.scales.x.min = -seconds;
            lane.members.forEach((signal, i) => {
                if (!windowData.has(signal.key)) {
                    const points = [];
                    let prev = null;
                    for (const sample of history[signal.key]) {
                        if (sample.ts < end - seconds * 1000) continue;
                        const x = (sample.ts - end) / 1000;
                        if (prev !== null && sample.ts - prev > gapMs) points.push({x, y: null});
                        points.push({x, y: sample.v});
                        prev = sample.ts;
                    }
                    windowData.set(signal.key, points);
                }
                const ds = chart.data.datasets[i];
                ds.data = windowData.get(signal.key);
                ds.pointRadius = ds.data.length === 1 ? 2 : 0;
            });
            updateLegend(lane);
            chart.update('none');
        }
    }
    function rebuild() {
        cursor = null;
        lanes.forEach(lane => lane.chart.destroy());
        stack.replaceChildren();
        const groups = new Map();
        signals.filter(s => selected.has(s.key)).forEach(signal => {
            if (!groups.has(signal.lane)) groups.set(signal.lane, []);
            groups.get(signal.lane).push(signal);
        });
        lanes = [...groups.values()].map((members, i) => makeLane(stack, members, false, i === groups.size - 1));
        if (!lanes.length) {
            const empty = document.createElement('p');
            empty.className = 'trace-empty';
            empty.textContent = '表示する系列を選択してください';
            stack.append(empty);
        }
        draw();
    }
    signals.forEach(signal => {
        const row = document.createElement('label');
        row.style.setProperty('--signal', signal.color);
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.value = signal.key;
        check.checked = selected.has(signal.key);
        const unit = document.createElement('small');
        unit.textContent = signal.unit;
        row.append(check, signal.label, unit);
        list.append(row);
        check.addEventListener('change', () => {
            if (check.checked) selected.add(signal.key);
            else selected.delete(signal.key);
            try { localStorage.setItem(preference, JSON.stringify([...selected])); } catch { /* Selection still applies in memory. */ }
            rebuild();
        });
    });
    range.addEventListener('change', () => { cursor = null; draw(); });
    rebuild();
    let pending = false;
    function scheduleDraw() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; draw(); });
    }
    setInterval(scheduleDraw, 1000);
    return scheduleDraw;
}

// Read-only RTDB inputs. The timing device owns lap boundaries and elapsed times.
function startPitTiming(db, number) {
    const el = id => document.getElementById(id);
    const points = [];
    let session, lastStamp = null, newSegment = true, lastReceived = null, staleTimer;

    function showFixStatus(text) {
        el('gpsStatus').textContent = text;
    }
    function drawTrack(fix) {
        // Local tangent-plane approximation; both axes use the same scale, north up.
        const svg = el('trackMap');
        const width = Math.max(1, svg.clientWidth);
        const height = Math.max(1, svg.clientHeight);
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        const path = el('gpsTrace'), dot = el('gpsPoint');
        dot.setAttribute('visibility', 'hidden');
        el('gpsEmpty').hidden = points.length > 0;
        if (!points.length) { path.removeAttribute('d'); return; }
        const origin = points[0];
        const lonScale = Math.cos(origin.lat * Math.PI / 180);
        const local = points.map(p => ({
            x: (((p.lon - origin.lon + 540) % 360) - 180) * lonScale,
            y: origin.lat - p.lat, start: p.start
        }));
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of local) {
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        const scale = Math.min(Math.max(1, width - 24) / Math.max(0.0001, maxX - minX),
            Math.max(1, height - 24) / Math.max(0.0001, maxY - minY));
        const screen = local.map(p => ({
            x: width / 2 + (p.x - (minX + maxX) / 2) * scale,
            y: height / 2 + (p.y - (minY + maxY) / 2) * scale, start: p.start
        }));
        path.setAttribute('d', screen.map((p, i) =>
            (i === 0 || p.start ? 'M' : 'L') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' '));
        if (fix) {
            const last = screen.at(-1);
            dot.setAttribute('cx', last.x); dot.setAttribute('cy', last.y);
            dot.setAttribute('visibility', 'visible');
        }
    }

    let hasFix = false;
    new ResizeObserver(() => drawTrack(hasFix)).observe(el('trackMap'));
    function receiveGPS(data) {
        const nextSession = data?.session_id ?? null;
        if (session !== nextSession || !data) {
            points.length = 0; lastStamp = null; lastReceived = null; newSegment = true; session = nextSession;
        }
        const stamp = number(data?.timestamp_ms);
        if (stamp !== null && lastStamp !== null && stamp < lastStamp) return;
        const lat = number(data?.lat), lon = number(data?.lon);
        clearTimeout(staleTimer);
        hasFix = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && data.valid !== false;
        el('gpsLat').textContent = hasFix ? lat.toFixed(6) + '°' : '—';
        el('gpsLon').textContent = hasFix ? lon.toFixed(6) + '°' : '—';
        const now = Date.now();
        if (hasFix) {
            const prev = points.at(-1);
            const gap = lastReceived !== null && now - lastReceived > 5000 ||
                stamp !== null && lastStamp !== null && stamp - lastStamp > 5000;
            if (!prev || newSegment || gap || prev.lat !== lat || prev.lon !== lon) {
                points.push({lat, lon, start: newSegment || gap});
                if (points.length > 5000) points.shift();
            }
            newSegment = false;
            lastReceived = now;
            const age = stamp === null ? null : now - stamp;
            showFixStatus(age === null || age > 5000 || age < -5000 ? '最終測位' : '測位中');
            if (age !== null && age >= -5000 && age <= 5000) {
                staleTimer = setTimeout(() => showFixStatus('最終測位'), Math.max(0, 5000 - age));
            }
        } else {
            newSegment = true;
            showFixStatus(data ? '測位なし' : '受信待ち');
        }
        if (stamp !== null) lastStamp = stamp;
        drawTrack(hasFix);
    }
    db.ref('livedata/gps').on('value', snapshot => receiveGPS(snapshot.val()), () => {
        receiveGPS(null);
        showFixStatus('受信エラー');
    });

    function duration(value, allowZero) {
        const ms = number(value);
        return Number.isSafeInteger(ms) && (ms > 0 || allowZero && ms === 0) ? ms : null;
    }
    function lapNumber(value) {
        const n = number(value);
        return Number.isSafeInteger(n) && n > 0 ? n : null;
    }
    function formatTime(ms) {
        if (ms === null) return '—';
        return Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
            '.' + String(ms % 1000).padStart(3, '0');
    }
    let previousRows = '';
    function receiveTiming(data) {
        const laps = new Map();
        for (const row of Object.values(data?.history ?? {})) {
            const n = lapNumber(row?.lap_number), time = duration(row?.time_ms, false);
            if (n !== null && time !== null) laps.set(n, time);
        }
        let best = duration(data?.best_ms, false);
        for (const time of laps.values()) best = best === null ? time : Math.min(best, time);
        el('lapNumber').textContent = 'LAP ' + (lapNumber(data?.lap_number) ?? '—');
        el('currentLap').textContent = formatTime(duration(data?.current_ms, true));
        el('bestLap').textContent = formatTime(best);
        const ordered = [...laps].sort((a, b) => b[0] - a[0]);
        const signature = JSON.stringify([best, ordered]);
        if (previousRows === signature) return;
        previousRows = signature;
        const table = el('lapHistory');
        table.replaceChildren();
        for (const [n, time] of ordered) {
            const row = table.insertRow();
            row.insertCell().textContent = n;
            row.insertCell().textContent = formatTime(time);
            row.insertCell().textContent = '+' + ((time - best) / 1000).toFixed(3);
        }
        if (!ordered.length) {
            const cell = table.insertRow().insertCell();
            cell.colSpan = 3; cell.textContent = '—';
        }
    }
    db.ref('livedata/lap_timing').on('value', snapshot => receiveTiming(snapshot.val()), () => {
        receiveTiming(null);
        el('lapNumber').textContent = '受信エラー';
    });
}

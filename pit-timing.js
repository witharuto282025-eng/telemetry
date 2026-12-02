// The timing device owns lap boundaries and elapsed times. The pit stores driver assignments separately.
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

    startLapRecords(db, number);
}

function startLapRecords(db, number) {
    const el = id => document.getElementById(id);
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
    const events = ['スキッドパッド', 'アクセラレーション', 'エンデュランス', 'オートクロス'];
    const bookRef = db.ref('lap_records');
    const dialog = el('lapRunDialog');
    let book = {}, timing = null, live = {};
    let bookReady = false, timingReady = false, savingRun = false, editingRun = null;
    let previousRows = '', writes = Promise.resolve(), queued = 0;
    let lastLiveSignature = '';

    function feedback(message) {
        el('lapFeedback').textContent = message;
        el('lapFeedback').hidden = !message;
    }
    function entryMap(history) {
        const entries = {};
        for (const [key, row] of Object.entries(history ?? {})) {
            const n = lapNumber(row?.lap_number), ms = duration(row?.time_ms, false);
            if (n !== null && ms !== null) entries['lap_' + key] = {lap_number: n, time_ms: ms};
        }
        return entries;
    }
    function sessionOf(data) { return data?.session_id == null ? '' : String(data.session_id); }
    function same(a, b) { return a && b && a.lap_number === b.lap_number && a.time_ms === b.time_ms; }

    // Freeze rows already present at handover. Once the sender clears a key it can
    // be reused by the new run, even if the lap number and measured time coincide.
    function capture(run, entries, session) {
        const sessionChanged = session !== run.source_session;
        const baseline = sessionChanged ? {} : {...run.baseline};
        const source = sessionChanged ? {} : {...run.source};
        const laps = {...run.laps};
        let count = run.count ?? 0, changed = sessionChanged;
        for (const map of [baseline, source]) {
            for (const key of Object.keys(map)) {
                if (!entries[key]) { delete map[key]; changed = true; }
            }
        }
        const incoming = Object.entries(entries).sort((a, b) => a[1].lap_number - b[1].lap_number);
        for (const [key, row] of incoming) {
            if (baseline[key] || same(laps[source[key]], row)) continue;
            if (!source[key]) source[key] = 'r' + (++count);
            laps[source[key]] = {...row, source_key: key};
            changed = true;
        }
        return changed ? {...run, baseline, source, source_session: session, count, laps} : run;
    }

    function render(historyChanged = true) {
        const active = book.runs?.[book.active_run];
        const current = duration(timing?.current_ms, true), n = lapNumber(timing?.lap_number);
        const carried = active && active.start_lap === n && active.start_ms === current &&
            active.start_session === sessionOf(timing) && !Object.keys(active.laps ?? {}).length;
        el('lapDriver').textContent = active?.driver || 'ドライバー未設定';
        el('lapEvent').textContent = active?.event || '競技未設定';
        el('lapNumber').textContent = 'LAP ' + (n ?? '—');
        el('currentLap').textContent = formatTime(carried ? null : current);
        el('bestLapLabel').textContent = active ? 'この競技の自己ベスト' : 'ベストラップ';

        if (!historyChanged) return;
        const ordered = [], represented = new Set(), bests = new Map();
        const legacyBest = duration(timing?.best_ms, false);
        if (legacyBest !== null) bests.set('', legacyBest);
        function append(key, row, run) {
            const group = run ? JSON.stringify([run.event, run.driver]) : '';
            ordered.push({row, run, group});
            bests.set(group, Math.min(bests.get(group) ?? Infinity, row.time_ms));
            represented.add(JSON.stringify([key, row.lap_number, row.time_ms]));
        }
        for (const [id, stored] of Object.entries(book.runs ?? {}).sort(([a], [b]) => a < b ? 1 : -1)) {
            const run = id === book.active_run && timingReady ? capture(stored, live, sessionOf(timing)) : stored;
            const rows = Object.entries(run.laps ?? {}).sort(([a], [b]) => Number(b.slice(1)) - Number(a.slice(1)));
            rows.forEach(([, row]) => append(row.source_key, row, run));
        }
        for (const [key, row] of Object.entries(live).sort((a, b) => b[1].lap_number - a[1].lap_number)) {
            if (!represented.has(JSON.stringify([key, row.lap_number, row.time_ms]))) append(key, row, null);
        }
        const group = active ? JSON.stringify([active.event, active.driver]) : '';
        el('bestLap').textContent = formatTime(bests.get(group) ?? null);
        const signature = JSON.stringify(ordered.map(({row, group}) => [row, group, bests.get(group)]));
        if (previousRows === signature) return;
        previousRows = signature;
        const table = el('lapHistory');
        table.replaceChildren();
        for (const {row, run, group} of ordered) {
            const tr = table.insertRow(), owner = tr.insertCell(), event = document.createElement('small');
            owner.className = 'lap-owner';
            event.textContent = run?.event || '競技未設定';
            owner.append(run?.driver || '未設定', event);
            tr.insertCell().textContent = row.lap_number;
            tr.insertCell().textContent = formatTime(row.time_ms);
            tr.insertCell().textContent = '+' + ((row.time_ms - bests.get(group)) / 1000).toFixed(3);
        }
        if (!ordered.length) {
            const cell = table.insertRow().insertCell();
            cell.colSpan = 4; cell.textContent = '—';
        }
    }

    // Transactions cover handovers and incoming results so two pit screens cannot
    // append the same result twice or modify a run after it has been closed.
    function storeCompleted() {
        const id = book.active_run, run = book.runs?.[id];
        if (!run || !bookReady || !timingReady) return;
        const entries = live, session = sessionOf(timing);
        // A clear and a subsequent reuse of lap_1 must stay distinct even when
        // Firebase acknowledges the preceding result after both snapshots arrive.
        if (!queued && capture(run, entries, session) === run) return;
        queued++;
        writes = writes.then(async () => {
            try {
                await bookRef.transaction(state => {
                    if (state?.active_run !== id || !state.runs?.[id]) return;
                    const saved = state.runs[id], merged = capture(saved, entries, session);
                    if (saved === merged) return;
                    state.runs[id] = merged;
                    return state;
                }, undefined, false);
            } catch {
                feedback('ラップ履歴を保存できません。Firebaseの書込権限と接続を確認してください。');
            } finally {
                queued--;
            }
        });
    }

    function setChoices(select, names, current, addLabel) {
        select.replaceChildren();
        names.forEach(name => select.add(new Option(name, 'name:' + name)));
        select.add(new Option(addLabel, 'new'));
        select.value = current && names.includes(current) ? 'name:' + current : select.options[0].value;
    }
    function updateForm() {
        for (const [choice, field, input] of [['eventChoice','newEventField','newEventName'],
            ['driverChoice','newDriverField','newDriverName']]) {
            const adding = el(choice).value === 'new';
            el(field).hidden = !adding;
            el(input).required = adding;
        }
        el('applyLapRun').disabled = !bookReady || !timingReady || savingRun;
        el('chooseLapRun').disabled = savingRun;
        if (bookReady && timingReady && el('lapFormStatus').textContent === 'Firebaseの受信待ち') {
            el('lapFormStatus').textContent = '';
        }
    }
    el('eventChoice').addEventListener('change', updateForm);
    el('driverChoice').addEventListener('change', updateForm);
    el('chooseLapRun').addEventListener('click', () => {
        const runs = Object.values(book.runs ?? {}), active = book.runs?.[book.active_run];
        editingRun = book.active_run ?? null;
        setChoices(el('eventChoice'), [...new Set([...events, ...runs.map(r => r.event)])], active?.event, '＋ カスタム競技');
        setChoices(el('driverChoice'), [...new Set(runs.map(r => r.driver))], active?.driver, '＋ 新規ドライバー');
        el('newDriverName').value = ''; el('newEventName').value = '';
        el('lapFormStatus').textContent = bookReady && timingReady ? '' : 'Firebaseの受信待ち';
        updateForm();
        dialog.showModal();
    });
    el('cancelLapRun').addEventListener('click', () => dialog.close());
    el('lapRunForm').addEventListener('submit', async event => {
        event.preventDefault();
        if (savingRun || !bookReady || !timingReady) return;
        function choice(select, input) {
            return el(select).value === 'new' ? el(input).value.trim() : el(select).value.slice(5);
        }
        const discipline = choice('eventChoice','newEventName'), driver = choice('driverChoice','newDriverName');
        if (!discipline || !driver) { el('lapFormStatus').textContent = '競技名とドライバー名を入力してください。'; return; }
        const id = bookRef.child('runs').push().key, expected = editingRun;
        const entries = live, session = sessionOf(timing);
        const next = {driver, event: discipline, baseline: entries, start_session: session, source_session: session,
            start_lap: lapNumber(timing?.lap_number), start_ms: duration(timing?.current_ms, true)};
        savingRun = true;
        updateForm();
        el('lapFormStatus').textContent = '保存中…';
        try {
            await writes;
            const result = await bookRef.transaction(state => {
                state = state ?? {};
                if ((state.active_run ?? null) !== expected) return;
                state.runs = state.runs ?? {};
                if (state.active_run) {
                    state.runs[state.active_run] = capture(state.runs[state.active_run], entries, session);
                }
                state.runs[id] = next;
                state.active_run = id;
                return state;
            }, undefined, false);
            if (!result.committed) { el('lapFormStatus').textContent = '別の端末で走行が変わりました。設定を開き直してください。'; return; }
            feedback('');
            dialog.close();
        } catch {
            el('lapFormStatus').textContent = '保存できません。Firebaseの書込権限と接続を確認してください。';
        } finally {
            savingRun = false;
            updateForm();
            storeCompleted();
        }
    });
    bookRef.on('value', snapshot => {
        const initial = !bookReady;
        book = snapshot.val() ?? {};
        bookReady = true;
        updateForm();
        render();
        if (initial) storeCompleted();
    }, () => {
        bookReady = false;
        updateForm();
        feedback('走行設定・履歴を読み込めません。');
    });
    db.ref('livedata/lap_timing').on('value', snapshot => {
        timing = snapshot.val();
        timingReady = true;
        const entries = entryMap(timing?.history);
        const signature = JSON.stringify([sessionOf(timing), entries, timing?.best_ms ?? null]);
        const changed = signature !== lastLiveSignature;
        if (changed) {
            live = entries;
            lastLiveSignature = signature;
            storeCompleted();
        }
        updateForm();
        render(changed);
    }, () => {
        timing = null; live = {}; timingReady = false; lastLiveSignature = '';
        updateForm(); render();
        el('lapNumber').textContent = '受信エラー';
    });
}

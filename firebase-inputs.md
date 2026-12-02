# 監視画面に送るFirebaseの変数

接続先は Firebase Realtime Database の `https://ofrac-telemetry-default-rtdb.firebaseio.com`。下記はデータベースのルートからの相対パス。送信側で計測値を数値に変換し、単位は付けずに送る。

| 書き込み先 | 画面に反映されるもの |
| --- | --- |
| `livedata/dashboard` | 車両の現在値、時系列グラフ、CAN接続表示、GoPro状態 |
| `livedata/servo` | サスペンションの実測値とSUSP接続表示 |
| `livedata/gps` | 緯度・経度と走行軌跡 |
| `livedata/lap_timing` | 現在ラップ、ベスト、完了ラップ履歴 |

## 車両・CAN

`livedata/dashboard` の直下に次のキーを置く。時系列グラフの横軸はブラウザーでの受信時刻を使う。

| キー | 意味 | 単位・値 |
| --- | --- | --- |
| `test_uptime` | CAN送信機の稼働カウンター | 数値。例としてESP32の起動後ミリ秒 |
| `rpm` | エンジン回転数 | rpm |
| `kph` | 車速 | km/h |
| `gear` | ギア | 段数、0でN |
| `tps` | スロットル開度 | % |
| `water_temp`, `oil_temp`, `air_temp` | 水温、油温、吸気温 | °C |
| `oil_p`, `fuel_p`, `map_kpa` | 油圧、燃圧、吸気管圧力 | kPa |
| `volts` | バッテリー電圧 | V |
| `lambda` | ラムダ | 無次元 |
| `advance` | 点火時期 | ° |
| `injection_ms` | 噴射時間 | ms |
| `calc_fuel_gs`, `calc_fuel_lph` | 送信側で計算した燃料流量 | それぞれg/s、L/h |
| `fuel_lph` | 燃料流量の受信値 | L/h |
| `total_fuel_l`, `total_fuel_l_v2` | 積算燃料消費、V2の積算燃料消費 | L。前者は既存の積算・リセット後表示にも使用 |
| `crank_errors`, `cam_errors` | クランク、カムのエラー回数 | 回 |

最初のスナップショットで数値を表示し、次の受信で `test_uptime` の変化を確認すると「接続中」になる。初回は2秒間変化を待つ。CANデータの受信が5秒間止まると「途絶」になる。車速がゼロでも接続状態を更新できるよう、停車中も稼働カウンターを更新する。

### GoPro

同じ `livedata/dashboard` の直下に置く。ヘッダーのGoPro接続表示には、CAN接続中かつ `gopro_connected = 1` が必要。

| キー | 意味・形式 |
| --- | --- |
| `gopro_connected`, `gopro_recording`, `gopro_charging`, `gopro_auto_mode` | 接続、録画、充電、自動モード。各値は数値の0または1 |
| `gopro_battery_pct` | バッテリー残量、0〜100 %。未取得は−1 |
| `gopro_battery_level` | 残量率が取れない場合の段階、0〜3 |
| `gopro_rec_elapsed_s` | 録画経過秒数 |
| `gopro_internal_temp` | 内部温度、°C。未取得は−1 |
| `gopro_sd_remain_sec` | SDカードの録画可能残り秒数 |

## サスペンション

`livedata/servo` の直下に置く。こちらの `test_uptime` はサスペンション側送信機の値。前回からの変化で接続を判定し、更新が5秒間途絶えると切断扱いになる。

| キー | 意味 | 単位・値 |
| --- | --- | --- |
| `test_uptime` | サスペンション側の稼働カウンター | 数値 |
| `home_us`, `push_us` | イニシャル位置、ボタン押下後の位置 | パルス幅 µs。画面でstepに換算するので両方送る |
| `current_step` | 現在のサーボ位置 | step |
| `switch_state` | ボタンの状態 | 数値の0または1 |
| `vol_a_raw`, `vol_b_raw` | つまみA、B | 生の読み取り値 |

## GPSとラップ

| パス | キー | 形式 |
| --- | --- | --- |
| `livedata/gps` | `lat`, `lon` | WGS84の緯度、経度（十進度）。同じ測位結果を一括で送る |
| 同上 | `timestamp_ms` | 測位時刻、Unixエポックのミリ秒。端末の起動後時間とは別 |
| 同上 | `valid`, `session_id` | 測位有効はJSONの真偽値、走行IDは文字列 |
| `livedata/lap_timing` | `lap_number`, `current_ms` | 現在の周回番号（1始まり）、現在ラップの経過ミリ秒（0以上の整数） |
| 同上 | `best_ms` | ベストのミリ秒（正の整数）。省略時は完了ラップ履歴の最短値 |
| 同上 | `history/<周回キー>/lap_number`, `history/<周回キー>/time_ms` | 完了した周の番号と確定タイム（正の整数、ms） |

GPSは受信した測位点を順に結ぶ。現在ラップの時計は `current_ms` の受信値を表示するので、走行中は計時機が更新する。計測ラインを通過したら、その周の確定タイムを履歴に加え、次の周回番号と経過時間を一括更新する。新しい走行ではベストと履歴も切り替える。[GPS・ラップの詳細仕様](timing-inputs.md)

## 書き込み例

以下は形式を示すサンプル値。各JSONを対応するノードに書き込む。複数の送信元が同じノードを使う場合は、自分のキーだけを `update()` またはRESTの `PATCH` で更新する。親ノードへの `set()` や `PUT` は既存の兄弟キーも置き換える。部分更新で古い数値を欠測に戻すには、そのキーに `null` を送る。

車両データ（`livedata/dashboard`）

```json
{"test_uptime":101000,"rpm":4200,"kph":38.5,"gear":2,"water_temp":78.4}
```

サスペンション（`livedata/servo`）

```json
{"test_uptime":94000,"home_us":1490,"push_us":1425,"current_step":2,"switch_state":1,"vol_a_raw":120,"vol_b_raw":80}
```

GPS（`livedata/gps`）。`timestamp_ms` は実際の測位時刻に置き換える。

```json
{"session_id":"run-01","lat":34.12345,"lon":135.12345,"timestamp_ms":1796083200000,"valid":true}
```

ラップ計時（`livedata/lap_timing`）。1周目が63.012秒で確定し、2周目の開始から10.235秒の例。

```json
{"lap_number":2,"current_ms":10235,"history":{"lap_1":{"lap_number":1,"time_ms":63012}}}
```

競技とドライバーはピット画面の「走行設定」で選べる。ピット画面が `lap_records` に走行と確定タイムを保存する。計時機が試技ごとに同じ履歴キーを再使用する場合は、`livedata/lap_timing/session_id` に試技固有の文字列を付ける。[ドライバー交代・計時機の送信仕様](timing-inputs.md)

// ==== 設定 ====
const RANGES = [
    { id: 'S', max: 50.0, class: 'status-s', voice: 'Sサイズ' },
    { id: 'M', max: 70.0, class: 'status-m', voice: 'Mサイズ' },
    { id: 'L', max: 999.0, class: 'status-l', voice: 'Lサイズ' }
];

// 既知の体重計サービスUUIDリスト（ここにあるものはアクセス許可される）
const KNOWN_SERVICE_UUIDS = [
    0xFFF0, // Renpho等 汎用
    0xFFF1, 
    0x181D, // Bluetooth公式 Weight Scale
    0x181B, // Bluetooth公式 Body Composition
    0xFFA0, // 
    0xFFB0, // スマホ連動系
    0xFFE0, // その他
    0xFE00, 
    "0000fff0-0000-1000-8000-00805f9b34fb",
    "0000181d-0000-1000-8000-00805f9b34fb"
];

const connectBtn = document.getElementById('connectBtn');
const weightDisplay = document.getElementById('weightDisplay');
const rankDisplay = document.getElementById('rankDisplay');
const app = document.getElementById('app');
const rawValSpan = document.getElementById('rawVal');
const statusLog = document.getElementById('statusLog');
const calcModeSelect = document.getElementById('calcMode');

let bluetoothDevice;
let lastWeight = 0;
let stableCount = 0;

function log(msg) {
    const timestamp = new Date().toLocaleTimeString();
    statusLog.innerHTML = `[${timestamp}] ${msg}\n` + statusLog.innerHTML;
    console.log(msg);
}

connectBtn.addEventListener('click', async () => {
    try {
        // 音声合成初期化（iOS対策）
        const uttr = new SpeechSynthesisUtterance(".");
        window.speechSynthesis.speak(uttr);

        log("検索を開始します...");

        // ステップ1: デバイスのスキャン
        // acceptAllDevices: true に加え、optionalServicesに全候補を入れるのがコツ
        bluetoothDevice = await navigator.bluetooth.requestDevice({
            acceptAllDevices: true, 
            optionalServices: KNOWN_SERVICE_UUIDS
        });

        log(`デバイス選択: "${bluetoothDevice.name}"`);
        
        // 切断時の処理
        bluetoothDevice.addEventListener('gattserverdisconnected', onDisconnected);

        // ステップ2: サーバーへの接続
        log("GATTサーバーに接続中...");
        const server = await bluetoothDevice.gatt.connect();
        log("接続成功！サービスを探します...");

        // ステップ3: 全サービスの取得
        // ここでエラーが出る場合、UUIDがoptionalServicesに不足している可能性がある
        const services = await server.getPrimaryServices();
        log(`${services.length}個のサービスを発見`);

        let targetChar = null;

        // ステップ4: 通知(Notify)可能な特性(Characteristic)を総当たりで探す
        for (const service of services) {
            log(`確認中: ${service.uuid}`);
            try {
                const characteristics = await service.getCharacteristics();
                for (const char of characteristics) {
                    // NotifyまたはIndicateを持っているか
                    if (char.properties.notify || char.properties.indicate) {
                        log(`★当たりを発見! UUID: ${char.uuid}`);
                        targetChar = char;
                        break;
                    }
                }
            } catch (err) {
                log(`スキップ: ${service.uuid} (${err})`);
            }
            if (targetChar) break;
        }

        if (!targetChar) {
            throw new Error("データ送信機能(Notify)が見つかりませんでした。別のデバイスを選んでください。");
        }

        // ステップ5: 通知の開始
        await targetChar.startNotifications();
        targetChar.addEventListener('characteristicvaluechanged', handleData);
        
        log("受信開始！体重計に乗ってください。");
        connectBtn.textContent = "接続中";
        connectBtn.style.backgroundColor = "#34C759";

    } catch (error) {
        log(`❌エラー: ${error.message}`);
        alert(`接続失敗:\n${error.message}`);
    }
});

function onDisconnected() {
    log("切断されました");
    connectBtn.textContent = "再接続";
    connectBtn.style.backgroundColor = "#007AFF";
    resetRank();
}

function handleData(event) {
    const value = event.target.value;
    const data = new Uint8Array(value.buffer);
    
    // データ長チェック
    if (data.length < 2) return;

    // RENPHO等の解析ロジック
    // 多くの安価なBLEスケールは、データのどこかに「重量 * 100」等の数値を入れている
    // ビッグエンディアンかリトルエンディアンか、オフセット位置を推定
    
    let rawVal = 0;
    
    // パターン検索
    // データの中に、それらしい数値（現在の体重に近い値）がないか探すのは難しいので
    // 代表的な位置（Index 2,3 または 1,2）を採用
    if (data.length >= 4) {
        // [Header, Flag, High, Low, ...] パターン
        rawVal = (data[2] << 8) + data[3];
    } else {
        // [High, Low] パターン
        rawVal = (data[0] << 8) + data[1];
    }

    rawValSpan.innerText = rawVal;

    // 計算モード適用
    const mode = calcModeSelect.value;
    let weight = 0;
    
    switch(mode) {
        case 'div20':  weight = rawVal / 20; break; // RENPHOは0.05kg刻みが多いので x20
        case 'div100': weight = rawVal / 100; break;
        case 'div10':  weight = rawVal / 10; break;
    }

    updateUI(weight);
}

function updateUI(weight) {
    // 明らかな異常値を除外
    if (weight > 300 || weight <= 0.5) return;

    weightDisplay.innerText = weight.toFixed(2);

    // 安定判定
    if (Math.abs(lastWeight - weight) < 0.05) {
        stableCount++;
    } else {
        stableCount = 0;
        resetRank();
    }
    lastWeight = weight;

    // 約1秒安定したら確定
    if (stableCount > 8) { 
        determineRank(weight);
    }
}

function determineRank(weight) {
    // 連続発話防止
    const lastSpoken = parseFloat(app.getAttribute('data-last-spoken') || 0);
    if (Math.abs(lastSpoken - weight) < 0.1) return;

    let currentRank = null;
    for (const range of RANGES) {
        if (weight < range.max) {
            currentRank = range;
            break;
        }
    }

    if (currentRank) {
        app.className = currentRank.class;
        rankDisplay.innerText = currentRank.id;

        const intPart = Math.floor(weight);
        const decPart = Math.round((weight % 1) * 10);
        let text = `${currentRank.voice}、${intPart}キロ`;
        if (decPart > 0) text += `${decPart}`; // 「65キロ5」のように読む

        speak(text);
        app.setAttribute('data-last-spoken', weight.toFixed(2));
    }
}

function resetRank() {
    if(app.className !== 'status-waiting') {
        app.className = 'status-waiting';
        rankDisplay.innerText = '--';
    }
}

function speak(text) {
    if (window.speechSynthesis.speaking) return;
    const uttr = new SpeechSynthesisUtterance(text);
    uttr.lang = "ja-JP";
    window.speechSynthesis.speak(uttr);
}
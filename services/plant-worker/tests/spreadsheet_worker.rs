use std::io::Write;
use std::process::{Command, Stdio};

const WORKBOOK: &[u8] = include_bytes!("fixtures/legacy-inspection.xls");
const WORKER: &str = env!("CARGO_BIN_EXE_plant-worker");

#[test]
fn legacy_xls_child_reads_inspection_data() {
    let mut child = Command::new(WORKER)
        .args(["parse-spreadsheet", "100", "10", "67108864", "Inspection"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(WORKBOOK).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let json: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(json["Ok"]["sheetName"], "Inspection");
    assert_eq!(
        json["Ok"]["rows"][0],
        serde_json::json!(["03/11/2026", "D31-CX1", "Load"])
    );
}

#[cfg_attr(
    not(any(target_os = "linux", windows)),
    ignore = "requires Linux prlimit or Windows job limits"
)]
#[tokio::test]
async fn excel_routes_round_trip_xlsx_and_accept_xls_through_the_limited_child() {
    use std::time::Duration;

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let token = "test-legacy-excel-service-token-0001";
    let mut command = tokio::process::Command::new(WORKER);
    command.env_clear();
    #[cfg(windows)]
    if let Some(system_root) = std::env::var_os("SystemRoot") {
        // Winsock needs SystemRoot when the test starts the HTTP server.
        command.env("SystemRoot", system_root);
    }
    let mut worker = command
        .env("PORT", port.to_string())
        .env("SERVICE_TOKEN", token)
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let base = format!("http://127.0.0.1:{port}");
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            assert!(
                worker.try_wait().unwrap().is_none(),
                "test worker exited during startup"
            );
            if client
                .get(format!("{base}/health/live"))
                .send()
                .await
                .is_ok_and(|r| r.status().is_success())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("test worker startup");
    let format = serde_json::json!({
        "sheets": [{
            "name": "Inspection",
            "headers": ["Date", "Kompresor", "Catatan"],
            "rows": [[
                { "t": "date", "v": "2026-11-03" },
                { "t": "string", "v": "D31-CX1" },
                { "t": "string", "v": "=A1" }
            ]]
        }]
    });
    let exported = client
        .post(format!("{base}/internal/excel/compressed-air/export"))
        .header("x-plant-service-token", token)
        .json(&format)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .bytes()
        .await
        .unwrap();

    for (bytes, expected) in [
        (
            exported,
            serde_json::json!(["03/11/2026", "D31-CX1", "=A1"]),
        ),
        (
            WORKBOOK.into(),
            serde_json::json!(["03/11/2026", "D31-CX1", "Load"]),
        ),
    ] {
        let response = client
            .post(format!("{base}/internal/excel/parse?sheet=Inspection"))
            .header("x-plant-service-token", token)
            .header("x-request-id", "excel-round-trip")
            .body(bytes)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .unwrap();
        let status = response.status();
        assert_eq!(response.headers()["x-request-id"], "excel-round-trip");
        let json: serde_json::Value = response.json().await.unwrap();
        assert!(status.is_success(), "{status}: {json}");
        assert_eq!(json["sheetName"], "Inspection");
        assert_eq!(json["rowCount"], 1);
        assert_eq!(json["rows"][0], expected);
    }
}

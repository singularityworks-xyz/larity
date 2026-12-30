use crate::audio::mixer::{BoundedMixerQueue, MixerMessage, SourceType};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStdout, Command};
use tokio::time::timeout;

const PULSE: &[&str] = &[
    "-d",
    "@DEFAULT_MONITOR@",
    "--format=s16le",
    "--rate=16000",
    "--channels=1",
    "--latency-msec=20",
    "--process-time-msec=10",
    "--raw",
];
// PipeWire needs sink capture explicitly. A Pulse monitor alias is not a node ID.
// A dash selects raw stdout (no WAV header).
const PIPEWIRE: &[&str] = &[
    "--properties",
    "{ stream.capture.sink = true }",
    "--rate",
    "16000",
    "--channels",
    "1",
    "--format",
    "s16",
    "-",
];

async fn read_frame(
    reader: &mut (impl tokio::io::AsyncRead + Unpin),
) -> Result<MixerMessage, String> {
    let mut bytes = [0; 1024];
    timeout(Duration::from_secs(3), reader.read_exact(&mut bytes))
        .await
        .map_err(|_| "monitor did not deliver audio".to_string())?
        .map_err(|err| err.to_string())?;
    Ok(MixerMessage {
        source: SourceType::Sys,
        timestamp_ms: super::engine::now_ms(),
        samples: bytes
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(i16::from_le_bytes)
            .collect(),
    })
}

async fn open_monitor(
    tool: &str,
    args: &[&str],
) -> Result<(Child, ChildStdout, MixerMessage), String> {
    let mut child = Command::new(tool)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut reader = child.stdout.take().ok_or("Monitor pipe unavailable")?;
    let first = read_frame(&mut reader).await?;
    Ok((child, reader, first))
}

async fn select_monitor() -> Result<(&'static str, (Child, ChildStdout, MixerMessage)), String> {
    match open_monitor("parec", PULSE).await {
        Ok(monitor) => Ok(("parec", monitor)),
        Err(pulse) => open_monitor("pw-record", PIPEWIRE)
            .await
            .map(|monitor| ("pw-record", monitor))
            .map_err(|pipe| {
                format!("Check your output and recording tools (parec: {pulse}, pw-record: {pipe})")
            }),
    }
}

// Called on a blocking capture worker. Validate a complete frame before reporting success.
pub fn start_linux_sys_capture(
    tx: BoundedMixerQueue,
    failed: Arc<AtomicBool>,
) -> Result<(&'static str, tauri::async_runtime::JoinHandle<()>), String> {
    let (backend, (child, mut reader, first)) =
        tokio::runtime::Handle::current().block_on(select_monitor())?;
    let mut clock = super::engine::FrameClock::default();
    clock.next(first.timestamp_ms);
    tx.send_drop_oldest(first);
    let task = tauri::async_runtime::spawn(async move {
        let _child = child;
        while !tx.is_closed() {
            match read_frame(&mut reader).await {
                Ok(mut frame) => {
                    frame.timestamp_ms = clock.next(frame.timestamp_ms);
                    tx.send_drop_oldest(frame)
                }
                Err(_) => {
                    failed.store(true, Ordering::Release);
                    return;
                }
            }
        }
    });
    Ok((backend, task))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reject_early_exit_and_decode_pcm_without_losing_the_first_frame() {
        assert!(read_frame(&mut &[0; 100][..]).await.is_err());
        let data = [0x34, 0x12].repeat(512);
        let frame = read_frame(&mut data.as_slice()).await.unwrap();
        assert_eq!(frame.samples, vec![0x1234; 512]);
    }

    #[tokio::test]
    #[ignore = "requires the isolated null sink in scripts/test-desktop-pulse.sh"]
    async fn pulse_null_sink_receives_pcm() {
        assert!(
            std::env::var("PULSE_SERVER")
                .unwrap()
                .starts_with("unix:/tmp/larity-pulse.")
        );
        let sink = Command::new("pactl")
            .arg("get-default-sink")
            .output()
            .await
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&sink.stdout).trim(),
            "larity_fixture"
        );
        verify_monitor(
            "parec",
            Command::new("pacat").args([
                "--playback",
                "--device=larity_fixture",
                "--format=s16le",
                "--channels=1",
                "--rate=16000",
                "--latency-msec=30",
                "--raw",
            ]),
        )
        .await;
    }

    #[tokio::test]
    #[ignore = "requires the isolated null sink in scripts/test-desktop-pipewire.sh"]
    async fn pipewire_fallback_receives_pcm() {
        let dir = std::env::var("PIPEWIRE_RUNTIME_DIR").unwrap();
        assert!(dir.starts_with("/tmp/larity-pipewire."));
        assert_eq!(
            std::env::var("PULSE_SERVER").unwrap(),
            format!("unix:{dir}/unavailable")
        );
        verify_monitor(
            "pw-record",
            Command::new("pw-play").args([
                "--rate",
                "16000",
                "--channels",
                "1",
                "--format",
                "s16",
                "--target",
                "larity_null",
                "-",
            ]),
        )
        .await;
    }

    async fn verify_monitor(expected: &str, player: &mut Command) {
        use tokio::io::AsyncWriteExt;
        let (backend, (_monitor, mut reader, _)) = select_monitor().await.unwrap();
        assert_eq!(backend, expected);
        let mut playback = player
            .stdin(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut writer = playback.stdin.take().unwrap();
        // A known bipolar pulse train, played exclusively into the virtual sink.
        let bytes = [10000i16; 16]
            .into_iter()
            .chain([-10000i16; 16])
            .flat_map(i16::to_le_bytes)
            .collect::<Vec<_>>()
            .repeat(500);
        writer.write_all(&bytes).await.unwrap();
        drop(writer);
        timeout(Duration::from_secs(5), async {
            loop {
                let frame = read_frame(&mut reader).await.unwrap();
                if frame.samples.iter().any(|&x| x > 5000)
                    && frame.samples.iter().any(|&x| x < -5000)
                {
                    break;
                }
            }
        })
        .await
        .expect("The virtual output did not reach the monitor");
    }
}

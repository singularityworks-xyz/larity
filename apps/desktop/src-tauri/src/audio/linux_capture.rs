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

// Called on a blocking capture worker. Validate a complete frame before reporting success.
pub fn start_linux_sys_capture(
    tx: BoundedMixerQueue,
    failed: Arc<AtomicBool>,
) -> Result<tauri::async_runtime::JoinHandle<()>, String> {
    let (child, mut reader, first) = tokio::runtime::Handle::current().block_on(async {
        match open_monitor("parec", PULSE).await {
            Ok(monitor) => Ok(monitor),
            Err(pulse) => open_monitor("pw-record", PIPEWIRE).await.map_err(|pipe| {
                format!("Check your output and recording tools (parec: {pulse}, pw-record: {pipe})")
            }),
        }
    })?;
    let mut clock = super::engine::FrameClock::default();
    clock.next(first.timestamp_ms);
    tx.send_drop_oldest(first);
    Ok(tauri::async_runtime::spawn(async move {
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
    }))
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
}

//! Test-only Rust uploader candidate. The WebView remains the sole production
//! uploader until the two transports can be compared on all desktop targets.
use super::mixer::build_tagged_frame;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{collections::VecDeque, time::Duration};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, accept_async, connect_async, tungstenite::Message,
};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Default)]
struct Upload {
    next: [u32; 2],
    base: [u32; 2],
    anchor: Option<u64>,
    announced: bool,
    incomplete: bool,
    replay: VecDeque<(usize, u32, Message)>,
}
impl Upload {
    fn restart(&mut self) {
        self.base = self.next;
    }
    fn capture(&mut self, ch: usize, sequence: u32, ts: u64, samples: &[i16]) {
        let seq = self.base[ch] + sequence;
        if seq < self.next[ch] {
            return;
        }
        self.incomplete |= seq != self.next[ch];
        self.next[ch] = seq + 1;
        self.anchor.get_or_insert(ts);
        if self.replay.len() >= 1876 {
            self.incomplete = true;
            self.replay.pop_front();
        }
        let packet = build_tagged_frame(ch as u8, ts, seq, samples);
        self.replay
            .push_back((ch, seq, Message::Binary(packet.into())));
    }
    fn ack(&mut self, event: &Value) {
        if event["type"] != "audio_recorded" {
            return;
        }
        let (Some(ch), Some(next)) = (event["channel"].as_u64(), event["nextSequence"].as_u64())
        else {
            return;
        };
        if ch > 1 || next > self.next[ch as usize] as u64 {
            return;
        }
        self.replay
            .retain(|(channel, seq, _)| *channel != ch as usize || *seq >= next as u32);
    }
    async fn flush(
        &mut self,
        socket: &mut Socket,
        end: bool,
    ) -> Result<(), tokio_tungstenite::tungstenite::Error> {
        if !self.announced
            && let Some(ts) = self.anchor
        {
            socket.send(Message::text(json!({"type":"audio_stream_start","clientTs":ts,"clientSendTs":super::engine::now_ms(),"sessionId":"s","userId":"u"}).to_string())).await?;
            self.announced = true;
        }
        for (_, _, msg) in &self.replay {
            socket.send(msg.clone()).await?;
        }
        if end {
            socket.send(Message::text(json!({"type":"audio_end","nextSequence":self.next,"complete":!self.incomplete}).to_string())).await?;
        }
        Ok(())
    }
}
#[tokio::test]
async fn loopback_replays_only_unconfirmed_channels_without_reanchoring() {
    tokio::time::timeout(Duration::from_secs(5), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "ws://{}/?sessionId=s&userId=u&role=host",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move {
            for round in 0..2 {
                let mut socket = accept_async(listener.accept().await.unwrap().0)
                    .await
                    .unwrap();
                if round == 0 {
                    let start = socket.next().await.unwrap().unwrap();
                    let value: Value = serde_json::from_str(start.to_text().unwrap()).unwrap();
                    assert_eq!(value["clientTs"], 1000);
                }
                for (channel, seq) in if round == 0 {
                    [(0, 0), (1, 0)]
                } else {
                    [(1, 0), (0, 1)]
                } {
                    let frame = socket.next().await.unwrap().unwrap().into_data();
                    assert_eq!(frame.len(), 1037);
                    assert_eq!(frame[0], 128 + channel);
                    assert_eq!(u32::from_le_bytes(frame[9..13].try_into().unwrap()), seq);
                    assert_eq!(&frame[13..15], &[0x34, 0x12]);
                }
                if round == 1 {
                    let end = socket.next().await.unwrap().unwrap();
                    let event: Value = serde_json::from_str(end.to_text().unwrap()).unwrap();
                    assert_eq!(
                        event,
                        json!({"type":"audio_end","complete":true,"nextSequence":[2,1]})
                    );
                }
                for ch in 0..=round {
                    let next = if ch == 0 { round + 1 } else { 1 };
                    socket
                        .send(Message::text(
                            json!({"type":"audio_recorded","channel":ch,"nextSequence":next})
                                .to_string(),
                        ))
                        .await
                        .unwrap();
                }
            }
        });
        let mut upload = Upload::default();
        let pcm = [0x1234; 512];
        upload.capture(0, 0, 1000, &pcm);
        upload.capture(1, 0, 1000, &pcm);
        for round in 0..2 {
            let (mut socket, _) = connect_async(&url).await.unwrap();
            upload.flush(&mut socket, round == 1).await.unwrap();
            for _ in 0..=round {
                let reply = socket.next().await.unwrap().unwrap();
                upload.ack(&serde_json::from_str(reply.to_text().unwrap()).unwrap());
            }
            if round == 0 {
                upload.restart();
                upload.capture(0, 0, 1032, &pcm);
            }
        }
        server.await.unwrap();
        assert!(upload.replay.is_empty() && !upload.incomplete);
    })
    .await
    .unwrap();
}

#[test]
fn overflow_and_invalid_acks_never_erase_gaps() {
    let mut state = Upload::default();
    for i in 0..1877 {
        state.capture(0, i, 1000 + i as u64 * 32, &[0; 512]);
    }
    for (kind, next) in [("audio_received", 1877), ("audio_recorded", 1878)] {
        state.ack(&json!({"type":kind,"channel":0,"nextSequence":next}));
    }
    assert_eq!(state.replay.len(), 1876);
    assert!(state.incomplete);
}

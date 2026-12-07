//! [INPUT]: 当前控制会话、已发送心跳和单调时钟。
//! [OUTPUT]: 检测心跳确认超时，记录重连与往返延迟。
//! [POS]: Runner 的连接状态；不参与任务续租或 OTA 确认。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::protocol::Command;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

const ACK_TIMEOUT: Duration = Duration::from_secs(35);

#[derive(Default)]
pub(super) struct Health {
    connected_at: Option<Instant>,
    session: Option<Uuid>,
    wait_since: Option<Instant>,
    pending: HashMap<String, Instant>,
    last_ack: Option<Instant>,
    last_ack_at: Option<chrono::DateTime<chrono::Utc>>,
    rtt_ms: Option<u64>,
    reconnect_count: u64,
    last_disconnect_reason: Option<&'static str>,
}

impl Health {
    pub fn connecting(&mut self) {
        self.connected_at = None;
        self.session = None;
        self.wait_since = None;
        self.pending.clear();
        self.last_ack = None;
    }

    pub fn connected(&mut self, now: Instant) {
        self.connected_at = Some(now);
    }

    pub fn negotiate(&mut self, session: Uuid, now: Instant) {
        if self.session.is_none() {
            self.session = Some(session);
            self.wait_since = Some(now);
        }
    }

    pub fn sent(&mut self, request: String, now: Instant) {
        self.pending
            .retain(|_, at| now.saturating_duration_since(*at) < ACK_TIMEOUT);
        self.pending.insert(request, now);
    }

    pub fn ack(&mut self, command: &Command, now: Instant) {
        if self.expired(now)
            || self.session.is_none()
            || command.signing_session_id.parse::<Uuid>().ok() != self.session
        {
            return;
        }
        let Some(sent) = self.pending.remove(&command.request_id) else {
            return;
        };
        if now.saturating_duration_since(sent) >= ACK_TIMEOUT {
            return;
        }
        if self.last_ack.is_some_and(|last| sent <= last) {
            return;
        }
        self.last_ack = Some(sent);
        self.wait_since = Some(now);
        self.last_ack_at = Some(chrono::Utc::now());
        self.rtt_ms = Some(now.saturating_duration_since(sent).as_millis() as u64);
    }

    pub fn expired(&self, now: Instant) -> bool {
        self.wait_since
            .is_some_and(|since| now.saturating_duration_since(since) >= ACK_TIMEOUT)
    }

    pub fn stable(&self, now: Instant) -> bool {
        self.connected_at
            .is_some_and(|at| now.saturating_duration_since(at) >= ACK_TIMEOUT)
            && (self.session.is_none() || self.last_ack.is_some() && !self.expired(now))
    }

    pub fn disconnected(&mut self, reason: &'static str) {
        self.connecting();
        self.reconnect_count = self.reconnect_count.saturating_add(1);
        self.last_disconnect_reason = Some(reason);
    }

    pub fn diagnostics(&self) -> Value {
        json!({
            "state": if self.connected_at.is_some() {
                "connected"
            } else if self.reconnect_count > 0 {
                "reconnecting"
            } else {
                "connecting"
            },
            "last_ack_at": self.last_ack_at,
            "rtt_ms": self.rtt_ms,
            "reconnect_count": self.reconnect_count,
            "last_disconnect_reason": self.last_disconnect_reason,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeout_requires_negotiation_and_current_heartbeat_ack() {
        let now = Instant::now();
        let mut health = Health::default();
        health.connected(now);
        assert!(!health.expired(now + ACK_TIMEOUT));
        let session = Uuid::new_v4();
        let request = Uuid::new_v4().to_string();
        health.negotiate(session, now);
        health.sent(request.clone(), now + Duration::from_secs(10));
        let mut ack = Command {
            kind: "heartbeat_ack".into(),
            request_id: request,
            signing_session_id: Uuid::new_v4().to_string(),
            ..Default::default()
        };
        health.ack(&ack, now + Duration::from_secs(11));
        assert!(health.expired(now + ACK_TIMEOUT));
        ack.signing_session_id = session.to_string();
        health.ack(&ack, now + Duration::from_secs(11));
        assert!(!health.expired(now + ACK_TIMEOUT));
        assert!(health.stable(now + ACK_TIMEOUT));
        assert_eq!(health.diagnostics()["rtt_ms"], 1000);
        health.ack(&ack, now + Duration::from_secs(30));
        assert!(health.expired(now + Duration::from_secs(46)));
        let late_request = Uuid::new_v4().to_string();
        health.sent(late_request.clone(), now + Duration::from_secs(40));
        ack.request_id = late_request;
        health.ack(&ack, now + Duration::from_secs(46));
        assert!(health.expired(now + Duration::from_secs(46)));
        health.disconnected("heartbeat_ack_timeout");
        assert_eq!(health.diagnostics()["reconnect_count"], 1);
        assert_eq!(health.diagnostics()["state"], "reconnecting");
        health.connected(now + Duration::from_secs(46));
        health.negotiate(Uuid::new_v4(), now + Duration::from_secs(46));
        health.ack(&ack, now + Duration::from_secs(47));
        assert!(health.expired(now + Duration::from_secs(81)));
    }
}

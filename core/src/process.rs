//! Run child processes with cancellation, timeouts, and line output.

use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub struct Output {
    pub status: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

pub enum Failure {
    Spawn(std::io::Error),
    Timeout,
    Cancelled,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Failure::Spawn(error) => write!(f, "could not start: {error}"),
            Failure::Timeout => write!(f, "timed out"),
            Failure::Cancelled => write!(f, "cancelled"),
        }
    }
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// Run a command. Stdout is captured, or sent line by line to `on_line` when given.
/// Stderr lines always go to `on_stderr`.
pub fn run(
    mut command: Command,
    timeout: Option<Duration>,
    cancel: &AtomicBool,
    mut on_line: Option<&mut dyn FnMut(String)>,
    on_stderr: &mut dyn FnMut(String),
) -> Result<Output, Failure> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(Failure::Spawn)?;
    let (sender, receiver) = mpsc::channel::<(bool, Option<Vec<u8>>)>();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let streaming = on_line.is_some();
    let out_sender = sender.clone();
    let out_thread = std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        if streaming {
            let mut line = Vec::new();
            while reader.read_until(b'\n', &mut line).map(|n| n > 0).unwrap_or(false) {
                let _ = out_sender.send((true, Some(std::mem::take(&mut line))));
            }
            Vec::new()
        } else {
            let mut all = Vec::new();
            let _ = reader.read_to_end(&mut all);
            all
        }
    });
    let err_thread = std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut line = Vec::new();
        while reader.read_until(b'\n', &mut line).map(|n| n > 0).unwrap_or(false) {
            let _ = sender.send((false, Some(std::mem::take(&mut line))));
        }
    });
    let start = Instant::now();
    let mut stderr_text = String::new();
    let status = loop {
        while let Ok((is_stdout, Some(bytes))) = receiver.try_recv() {
            let text = String::from_utf8_lossy(&bytes).trim_end().to_string();
            if is_stdout {
                if let Some(callback) = on_line.as_mut() {
                    callback(text);
                }
            } else {
                stderr_text.push_str(&text);
                stderr_text.push('\n');
                on_stderr(text);
            }
        }
        if cancel.load(Ordering::Relaxed) {
            stop(&mut child);
            return Err(Failure::Cancelled);
        }
        if timeout.is_some_and(|limit| start.elapsed() > limit) {
            stop(&mut child);
            return Err(Failure::Timeout);
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if let Ok((is_stdout, Some(bytes))) = receiver.recv_timeout(Duration::from_millis(100)) {
                    let text = String::from_utf8_lossy(&bytes).trim_end().to_string();
                    if is_stdout {
                        if let Some(callback) = on_line.as_mut() {
                            callback(text);
                        }
                    } else {
                        stderr_text.push_str(&text);
                        stderr_text.push('\n');
                        on_stderr(text);
                    }
                }
            }
            Err(error) => return Err(Failure::Spawn(error)),
        }
    };
    let stdout = out_thread.join().unwrap_or_default();
    let _ = err_thread.join();
    for (is_stdout, bytes) in receiver.try_iter() {
        let Some(bytes) = bytes else { continue };
        let text = String::from_utf8_lossy(&bytes).trim_end().to_string();
        if is_stdout {
            if let Some(callback) = on_line.as_mut() {
                callback(text);
            }
        } else {
            stderr_text.push_str(&text);
            stderr_text.push('\n');
            on_stderr(text);
        }
    }
    Ok(Output { status: status.code().unwrap_or(-1), stdout, stderr: stderr_text })
}

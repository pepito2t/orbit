//! The agent loop: ask the model, run the tools it asks for, send the results back, until it
//! answers. Reading tools run at once; writing tools wait for the user's yes. What decides
//! is Rust, by tool name: an unknown tool is refused, and arguments that are not valid JSON
//! go back to the model as an error, never to a tool.

use std::future::Future;

use serde_json::Value;
use tokio::sync::Notify;

use crate::{AiError, Provider, Stop, ToolCall, ToolOutcome, ToolSpec};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolKind {
    /// Runs without asking (search, read).
    Read,
    /// Changes the workspace: runs only after the user approves this exact call.
    Write,
}

/// What the loop needs from the app.
pub trait ToolHost: Send + Sync {
    fn specs(&self) -> Vec<ToolSpec>;
    /// `None`: not a tool this app has.
    fn kind(&self, name: &str) -> Option<ToolKind>;
    /// Runs a tool on its validated input; `Err` text goes back to the model.
    fn run(&self, name: &str, input: &Value)
        -> impl Future<Output = Result<String, String>> + Send;
    /// Asks the user about a writing call (shown with exactly these arguments).
    fn confirm(
        &self,
        call_id: &str,
        name: &str,
        input: &Value,
    ) -> impl Future<Output = bool> + Send;
    /// Visible text as the model writes it.
    fn text(&self, delta: &str);
    /// Called after every change to the history, to save it.
    fn saved(&self, history: &[Value]) -> impl Future<Output = ()> + Send;
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Model turns per user message.
    pub max_iterations: usize,
    /// Longer tool results are cut (and say so).
    pub max_result_chars: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_iterations: 12,
            max_result_chars: 20_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The model answered; its final text.
    Answered(String),
    /// The user refused a change: the model was told, and the run stopped there.
    Refused,
    /// The provider declined, or the output was cut: nothing from that turn was run.
    Stopped(String),
    /// Too many turns for one message.
    IterationCap,
}

fn truncate(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        return text;
    }
    let kept: String = text.chars().take(max).collect();
    format!("{kept}\n[… tronqué : résultat trop long]")
}

fn error(id: &str, message: &str) -> ToolOutcome {
    ToolOutcome {
        id: id.to_owned(),
        content: message.to_owned(),
        is_error: true,
    }
}

/// Runs the agent from the current history (ending with the user's message).
pub async fn run_agent(
    provider: &Provider,
    host: &impl ToolHost,
    system: &str,
    history: &mut Vec<Value>,
    limits: Limits,
    cancel: &Notify,
) -> Result<Outcome, AiError> {
    // A call left open (the app quit while asking) makes the history invalid: close it.
    let open = provider.dangling(history);
    if !open.is_empty() {
        let closed: Vec<ToolOutcome> = open
            .iter()
            .map(|id| error(id, "Annulé : l'app a été fermée avant la réponse."))
            .collect();
        provider.push_results(history, &closed);
        host.saved(history).await;
    }
    let specs = host.specs();
    for _ in 0..limits.max_iterations {
        let mut on_text = |delta: &str| host.text(delta);
        let turn = provider
            .turn(system, history, &specs, &mut on_text, cancel)
            .await?;
        history.push(turn.assistant.clone());
        host.saved(history).await;
        if turn.calls.is_empty() {
            return Ok(match turn.stop {
                Stop::Refusal => Outcome::Stopped("Le fournisseur a refusé de répondre.".into()),
                Stop::MaxTokens => Outcome::Stopped("Réponse coupée (limite de longueur).".into()),
                _ => Outcome::Answered(turn.text),
            });
        }
        if matches!(turn.stop, Stop::MaxTokens | Stop::Refusal) {
            // A cut or declined turn may carry a truncated call: answer, never run it.
            let skipped: Vec<ToolOutcome> = turn
                .calls
                .iter()
                .map(|call| error(&call.id, "Non exécuté : réponse interrompue."))
                .collect();
            provider.push_results(history, &skipped);
            host.saved(history).await;
            return Ok(Outcome::Stopped(
                "Réponse interrompue ; rien n'a été exécuté.".into(),
            ));
        }
        let mut results = Vec::with_capacity(turn.calls.len());
        let mut refused = false;
        for call in &turn.calls {
            let result = if refused {
                error(
                    &call.id,
                    "Non exécuté : une action précédente a été refusée.",
                )
            } else {
                match outcome(host, call, limits).await {
                    Step::Done(result) => result,
                    Step::Refused(result) => {
                        refused = true;
                        result
                    }
                }
            };
            results.push(result);
        }
        provider.push_results(history, &results);
        host.saved(history).await;
        if refused {
            return Ok(Outcome::Refused);
        }
    }
    Ok(Outcome::IterationCap)
}

enum Step {
    Done(ToolOutcome),
    Refused(ToolOutcome),
}

async fn outcome(host: &impl ToolHost, call: &ToolCall, limits: Limits) -> Step {
    let Some(kind) = host.kind(&call.name) else {
        return Step::Done(error(&call.id, &format!("Outil inconnu : {}", call.name)));
    };
    let input = match &call.input {
        Ok(input) if input.is_object() => input,
        Ok(_) => {
            return Step::Done(error(
                &call.id,
                "L'entrée de l'outil doit être un objet JSON.",
            ))
        }
        Err(problem) => return Step::Done(error(&call.id, problem)),
    };
    if kind == ToolKind::Write && !host.confirm(&call.id, &call.name, input).await {
        return Step::Refused(error(
            &call.id,
            "Refusé par l'utilisateur : rien n'a été modifié.",
        ));
    }
    Step::Done(match host.run(&call.name, input).await {
        Ok(content) => ToolOutcome {
            id: call.id.clone(),
            content: truncate(content, limits.max_result_chars),
            is_error: false,
        },
        Err(problem) => error(&call.id, &problem),
    })
}

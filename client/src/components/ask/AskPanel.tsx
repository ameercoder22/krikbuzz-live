import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, askMatch } from '../../lib/api';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { InputField } from '../ui/InputField';
import { LoadingSkeleton } from '../ui/States';

const ASK_MAX_LENGTH = 200;
const EXAMPLES = [
  "What's the score?",
  'Who is the top scorer?',
  'What is the run rate?',
  'What happened in the last over?',
  'How many sixes so far?',
];

type AskState =
  | { status: 'idle' }
  | { status: 'loading'; question: string }
  | { status: 'answered'; question: string; answer: string }
  | { status: 'error'; question: string; message: string };

interface AskPanelProps {
  matchId: string;
  token: string | null;
}

export function AskPanel({ matchId, token }: AskPanelProps) {
  const [draft, setDraft] = useState('');
  const [state, setState] = useState<AskState>({ status: 'idle' });
  const latestRequestRef = useRef(0);
  const loading = state.status === 'loading';

  useEffect(() => {
    latestRequestRef.current += 1;
    setState({ status: 'idle' });
  }, [matchId]);

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (loading || question.length === 0) return;
    const requestNumber = ++latestRequestRef.current;
    const isLatest = () => latestRequestRef.current === requestNumber;
    setState({ status: 'loading', question });
    try {
      const { answer } = await askMatch(matchId, question, token);
      if (!isLatest()) return;
      setState({ status: 'answered', question, answer });
      setDraft('');
    } catch (err) {
      if (!isLatest()) return;
      const message =
        err instanceof ApiError ? err.message : 'Could not get an answer. Check your connection.';
      setState({ status: 'error', question, message });
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(draft);
  };

  return (
    <Card variant="action" className="flex flex-col gap-4 min-w-0" aria-label="Ask the match">
      <header className="flex flex-col gap-1">
        <h2 className="font-title text-title-lg text-on-surface">Ask the Match</h2>
        <p className="font-body text-body-md text-on-surface-variant">
          Answers come only from this match's stored balls. No guesses.
        </p>
      </header>

      <form onSubmit={handleSubmit} className="flex items-end gap-2" aria-label="Ask a question">
        <div className="flex-1 min-w-0">
          <InputField
            label="Your question"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={ASK_MAX_LENGTH}
            placeholder="How many runs has Kohli scored?"
            autoComplete="off"
          />
        </div>
        <Button type="submit" disabled={loading || draft.trim().length === 0} className="shrink-0">
          Ask
        </Button>
      </form>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Example questions">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            disabled={loading}
            onClick={() => void ask(example)}
            className="px-3 py-2 rounded-full bg-surface-container-lowest border border-outline-variant/60 font-label text-label-sm text-on-surface-variant hover:text-primary hover:border-primary/60 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {example}
          </button>
        ))}
      </div>

      <div aria-live="polite" aria-busy={loading}>
        {state.status !== 'idle' ? (
          <div className="flex flex-col gap-2 rounded bg-surface-container-lowest border border-outline-variant/40 p-4">
            <p className="font-label text-label-lg text-on-surface-variant break-words">
              {state.question}
            </p>
            {state.status === 'loading' ? (
              <LoadingSkeleton className="h-6 w-3/4" label="Finding the answer" />
            ) : null}
            {state.status === 'answered' ? (
              <p className="font-body text-body-lg text-on-surface text-pretty">{state.answer}</p>
            ) : null}
            {state.status === 'error' ? (
              <p role="alert" className="font-body text-body-md text-error">
                {state.message}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

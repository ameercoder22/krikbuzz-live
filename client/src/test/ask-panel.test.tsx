import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskPanel } from '../components/ask/AskPanel';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function mockFetch(handler: () => Promise<Response> | Response) {
  const mock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => handler());
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function submit(question: string) {
  const input = screen.getByLabelText('Your question');
  fireEvent.change(input, { target: { value: question } });
  fireEvent.submit(input.closest('form')!);
  return input as HTMLInputElement;
}

describe('AskPanel', () => {
  it('shows a loading state, then announces the answer', async () => {
    let finish!: (res: Response) => void;
    const mock = mockFetch(() => new Promise<Response>((resolve) => (finish = resolve)));
    render(<AskPanel matchId="demo" token={null} />);
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();

    const input = submit('  What is the score?  ');
    expect(screen.getByLabelText('Finding the answer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "What's the score?" })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(mock).toHaveBeenCalledTimes(1);

    await act(async () => finish(json({ answer: 'India are 10/0 after 0.2 overs.' })));
    const answer = screen.getByText('India are 10/0 after 0.2 overs.');
    expect(answer.closest('[aria-live="polite"]')).not.toBeNull();
    expect(input.value).toBe('');

    const [url, init] = mock.mock.calls[0];
    expect(url).toBe('/api/matches/demo/ask');
    expect(JSON.parse(String(init?.body))).toEqual({ question: 'What is the score?' });
  });

  it('asks an example question in one tap, sending the token when signed in', async () => {
    const mock = mockFetch(() => json({ answer: 'No batter has scored yet.' }));
    render(<AskPanel matchId="demo" token="abc" />);
    fireEvent.click(screen.getByRole('button', { name: 'Who is the top scorer?' }));
    expect(await screen.findByText('No batter has scored yet.')).toBeInTheDocument();
    expect((mock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer abc');
  });

  it('keeps the question and explains rate limits and network failures', async () => {
    mockFetch(() => json({ error: 'You can ask 10 questions a minute. Try again in 20s.' }, 429));
    render(<AskPanel matchId="demo" token={null} />);
    const input = submit('score');
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 20s');
    expect(input.value).toBe('score');

    mockFetch(() => Promise.reject(new TypeError('offline')));
    submit('score');
    expect(await screen.findByText(/Check your connection/)).toBeInTheDocument();
  });
});

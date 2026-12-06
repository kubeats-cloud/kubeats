"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signIn, type LoginState } from "@/lib/auth-actions";
import { loginSchema } from "@/lib/validation/auth";

const INITIAL: LoginState = { error: null };

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, isPending] = useActionState(signIn, INITIAL);
  const [clientError, setClientError] = useState<string | null>(null);
  /*
   * HIDDEN BY DEFAULT, and it only ever toggles the input's `type`.
   *
   * No auth logic is involved: the field keeps its name, its maxLength and its
   * `autoComplete="current-password"`, so what is posted and what a password
   * manager sees are both unchanged. It exists because a rep typing a long
   * password on a phone keyboard has no other way to check it, and the
   * alternative is a failed sign-in they cannot explain.
   *
   * State, not a DOM poke: `type` has to be what React rendered, or the next
   * re-render (an error arriving, isPending flipping) would silently put the
   * dots back while the button still said "Hide password".
   */
  const [revealed, setRevealed] = useState(false);

  // First pass with the same schema the server action uses, so an obvious typo
  // is caught without a round trip. The server still re-validates.
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const parsed = loginSchema.safeParse({
      email: data.get("email"),
      password: data.get("password"),
    });

    if (!parsed.success) {
      event.preventDefault();
      setClientError("Enter a valid email address and your password.");
      return;
    }
    setClientError(null);
  }

  const error = clientError ?? state.error;

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-4">
      <input type="hidden" name="next" value={next} />

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          disabled={isPending}
          aria-invalid={error ? true : undefined}
          className="h-11"
          placeholder="you@example.com"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          {/* IQ6: the only new thing this screen gains. */}
          <Link
            href="/forgot-password"
            className="text-muted-foreground hover:text-foreground text-xs underline underline-offset-2"
          >
            Forgot password?
          </Link>
        </div>
        {/* The toggle sits INSIDE the field, so `relative` here and room for
            it in the input's own right padding — an overlay with no `pr` would
            cover the end of a long password. */}
        <div className="relative">
          <Input
            id="password"
            name="password"
            type={revealed ? "text" : "password"}
            autoComplete="current-password"
            maxLength={72}
            required
            disabled={isPending}
            aria-invalid={error ? true : undefined}
            className="h-11 pr-11"
          />
          <button
            type="button"
            /* `type="button"`, or it submits the form on every tap.
               Not disabled while signing in: checking what was typed is
               exactly what somebody does while waiting, and it cannot change
               what has already been posted. */
            onClick={() => setRevealed((shown) => !shown)}
            /* The accessible name says what the tap WILL DO, which is the
               convention for a toggle whose label changes with its state;
               `aria-pressed` carries the state itself for a reader that
               announces it. */
            aria-label={revealed ? "Hide password" : "Show password"}
            aria-pressed={revealed}
            aria-controls="password"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg focus-visible:ring-3 focus-visible:outline-none"
          >
            {revealed ? (
              <EyeOffIcon className="size-4" aria-hidden />
            ) : (
              <EyeIcon className="size-4" aria-hidden />
            )}
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          aria-live="polite"
          className="bg-danger-subtle text-danger-subtle-foreground rounded-md px-3 py-2 text-sm"
        >
          {error}
        </p>
      )}

      <Button type="submit" disabled={isPending} className="h-11 w-full">
        {isPending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

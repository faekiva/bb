export function LoadError({ error }: { error: Error }) {
  return (
    <p role="alert" className="text-xs text-destructive">
      The thread graph could not be loaded: {error.message}
    </p>
  );
}

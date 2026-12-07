// What a refused request says, as text: the server answers with "error" or a list of "errors".
export function errorText(data: unknown, text: string, status: string): string {
  const d = data as { error?: unknown; errors?: unknown } | null;
  if (typeof d?.error === 'string' && d.error) return d.error;
  if (Array.isArray(d?.errors) && d.errors.length) return d.errors.join('; ');
  return text || status;
}

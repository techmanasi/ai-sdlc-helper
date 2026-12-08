// What a refused request says, as text: the server answers with "error" or a list of "errors".
export function errorText(data: unknown, text: string, status: string): string {
  const d = data as { error?: unknown; errors?: unknown; err?: unknown } | null;
  if (typeof d?.error === 'string' && d.error) return d.error;
  if (Array.isArray(d?.errors) && d.errors.length) return d.errors.join('; ');
  if (Array.isArray(d?.err) && d.err.length) return d.err.join('; ');
  return d && typeof d === 'object' ? status : text || status;
}

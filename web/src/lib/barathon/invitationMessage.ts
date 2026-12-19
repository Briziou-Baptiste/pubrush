import { formatFrDateTime, parseApiDate } from "../dateTime";

export function invitationMessage({ title, organizer, date, city, url }: {
  title: string; organizer?: string; date?: string | null; city?: string; url: string;
}) {
  const opening = organizer ? `🍻 ${organizer} t’invite à rejoindre son barathon “${title}” !` : `🍻 Tu es invité à rejoindre le barathon “${title}” !`;
  const details = [parseApiDate(date) ? `📅 ${formatFrDateTime(date)}` : "", city ? `📍 ${city}` : ""].filter(Boolean).join("\n");
  return [opening, details, "Des bars, des amis et une soirée qui promet de bons souvenirs !", "Prêt pour l’aventure ? 🔥", `Rejoins-nous sur PubRush :\n${url}`].filter(Boolean).join("\n\n");
}

export async function shareInvitation(title: string, text: string) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return "shared"; }
    catch (error) { if (error instanceof DOMException && error.name === "AbortError") return "cancelled"; }
  }
  await navigator.clipboard.writeText(text);
  return "copied";
}

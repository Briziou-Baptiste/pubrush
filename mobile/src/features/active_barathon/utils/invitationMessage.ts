export function invitationMessage({ title, organizer, date, city, url }: {
  title: string; organizer?: string; date?: string | null; city?: string; url: string;
}) {
  const opening = organizer ? `🍻 ${organizer} t’invite à rejoindre son barathon “${title}” !` : `🍻 Tu es invité à rejoindre le barathon “${title}” !`;
  const instant = date ? new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(date) ? date : date + "Z") : null;
  const formatted = instant && Number.isFinite(instant.getTime()) ? instant.toLocaleString("fr-FR", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }) : "";
  const details = [formatted ? `📅 ${formatted}` : "", city ? `📍 ${city}` : ""].filter(Boolean).join("\n");
  return [opening, details, "Des bars, des amis et une soirée qui promet de bons souvenirs !", "Prêt pour l’aventure ? 🔥", `Rejoins-nous sur PubRush :\n${url}`].filter(Boolean).join("\n\n");
}

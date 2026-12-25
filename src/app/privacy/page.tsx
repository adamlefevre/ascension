import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy policy · Ascension" };

/** Public: Google asks for this page before an OAuth app can be published. */
export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-6 py-10 text-sm leading-relaxed">
      <h1 className="text-xl font-semibold">Privacy policy</h1>
      <p>
        Ascension is a private planner run by one person for their own household. It is not offered to the public, and only
        the accounts its owner allows can sign in.
      </p>
      <h2 className="font-semibold">What it reads and stores</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Your Google account email address, and the tokens needed to keep your calendar in sync.</li>
        <li>Events on your Google calendars, so tasks can be planned around them. It can also add, change and delete events.</li>
        <li>From calendars subscribed by link, only the times you are busy.</li>
        <li>The tasks, projects, settings and assistant messages you enter, and details guests give when booking time.</li>
      </ul>
      <h2 className="font-semibold">Who else sees it</h2>
      <p>
        Data is kept in the owner&apos;s database and is not sold or used for advertising. It is processed by the services
        that run the app (Vercel for hosting, Neon for the database, Google for calendars). If the assistant is switched
        on, what you ask it and the calendar and task details it needs to answer are sent to Anthropic. Invitations are
        emailed to the addresses you choose. If the owner lets a household member connect ChatGPT, the titles and times of
        Family calendar events, and the times when both people are free, are sent to OpenAI as that person asks for them.
      </p>
      <p>
        Ascension&apos;s use of information received from Google APIs adheres to the{" "}
        <a className="underline" href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>
      <h2 className="font-semibold">Removing your data</h2>
      <p>
        You can revoke access at any time in your{" "}
        <a className="underline" href="https://myaccount.google.com/permissions">Google account permissions</a>. To have
        stored data deleted, ask the person who runs this copy of Ascension.
      </p>
    </main>
  );
}

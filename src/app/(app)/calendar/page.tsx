"use client";

import { CalendarOff } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { CalendarView } from "@/components/calendar/calendar-view";
import { Button, EmptyState } from "@/components/ui";
import { useApp } from "@/lib/store";

/** Alfred's calendar, inside Lamio. */
export default function CalendarPage() {
  const { calendar, me } = useApp();
  // The view reads the address (a reminder's link to a day and an event): it needs a Suspense boundary.
  if (calendar) {
    return (
      <Suspense>
        <CalendarView />
      </Suspense>
    );
  }
  const admin = me.role === "admin";
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <EmptyState
        icon={<CalendarOff className="size-6" />}
        title={admin ? "Le calendrier n'est pas branché" : "Le calendrier ne t'est pas ouvert"}
        action={
          <Link href="/modules">
            <Button size="sm" tabIndex={-1}>
              Voir les modules
            </Button>
          </Link>
        }
      >
        {admin ? <>Indique ALFRED_URL et ALFRED_API_TOKEN (un jeton « API en lecture et écriture » créé dans Alfred) dans le fichier .env.</> : <>Demande l&apos;accès à Alfred à un administrateur.</>}
      </EmptyState>
    </div>
  );
}

"use client";

import dynamic from "next/dynamic";

const ParcelApp = dynamic(() => import("@/components/parcel-app").then((mod) => mod.ParcelApp), { ssr: false });

export default function Page() {
  return <ParcelApp />;
}

import { EntradaNautica } from "@/components/marine/entrada-nautica";
import { getWorkspaceProfile } from "@/lib/workspace/profile";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "La Bambola · Operaciones",
  description: "Operaciones de paseo de La Bambola Morrocoy",
};

export default function NauticaPage() {
  return <EntradaNautica view={getWorkspaceProfile() === "marine" ? "crew" : "legacy"} />;
}

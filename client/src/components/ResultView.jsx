import { normalizeResultForDisplay } from "../utils/normalizeResult.js";
import SummaryObjectivesSection from "./result/SummaryObjectivesSection.jsx";
import FeaturesSection from "./result/FeaturesSection.jsx";
import TechStackSection from "./result/TechStackSection.jsx";
import MilestonesSection from "./result/MilestonesSection.jsx";
import GovernanceSection from "./result/GovernanceSection.jsx";

export default function ResultView({
  result,
  projectId = null,
  versionId = null,
  sourceText = "",
  canEdit = false,
  terminologyLabel = "phase",
  onVersionUpdated = null,
  onReanalysed = null,
}) {
  const data = normalizeResultForDisplay(result);

  if (!data) {
    return (
      <div className="card">
        <p className="muted">No analysis brief data available to render.</p>
      </div>
    );
  }

  return (
    <div className="result">
      <SummaryObjectivesSection data={data} />
      <FeaturesSection
        data={data}
        projectId={projectId}
        versionId={versionId}
        sourceText={sourceText}
        canEdit={canEdit}
        onVersionUpdated={onVersionUpdated}
      />
      <TechStackSection data={data} />
      <MilestonesSection data={data} terminologyLabel={terminologyLabel} />
      <GovernanceSection
        data={data}
        projectId={projectId}
        versionId={versionId}
        canEdit={canEdit}
        onVersionUpdated={onVersionUpdated}
        onReanalysed={onReanalysed}
      />
    </div>
  );
}

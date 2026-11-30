import type { BundleContent } from "@/core/library/bundle.port";
import type { ProjectInput } from "./project";

/** A whole project exported by another platform, converted to builder agents and library items. */
export interface ProjectExport {
  project: ProjectInput;
  content: BundleContent;
}

/**
 * Port: reads another platform's project export (a folder or an archive) into a builder project.
 * One adapter per platform (CX Agent Studio...); the container picks it by kind.
 */
export interface ProjectExportReader {
  read(location: string): Promise<ProjectExport>;
}

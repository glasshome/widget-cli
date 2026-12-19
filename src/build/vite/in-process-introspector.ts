import { type Introspector, introspectOnce } from "./index";

export const inProcessIntrospector: Introspector = (outFile) => introspectOnce(outFile);

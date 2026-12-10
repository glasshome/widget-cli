export const CHANGED_SEMANTICS: readonly { module: string; name: string; why: string }[] = [
  {
    module: "solid-js",
    name: "createRoot",
    why: "Solid 2 batches updates into a microtask; a root's signals settle after the call returns.",
  },
  {
    module: "solid-js",
    name: "createEffect",
    why: "Solid 2 splits an effect into a compute phase that tracks and an apply phase that writes.",
  },
  {
    module: "solid-js",
    name: "createRenderEffect",
    why: "Solid 2 splits a render effect into a compute phase that tracks and an apply phase that writes.",
  },
];

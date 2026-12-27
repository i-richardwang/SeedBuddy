import { useRef } from "react";

import { useAsyncAction } from "./useAsyncAction";
import { useDialog } from "./useDialog";

export function useLoadedDialog<Reads extends Record<string, unknown>>() {
  const action = useAsyncAction();
  const { show, close, ...dialog } = useDialog<Reads>();
  const seqRef = useRef(0);
  return {
    ...dialog,
    loading: action.busy,
    close: () => {
      seqRef.current += 1;
      close();
    },
    show: <Key extends keyof Reads>(
      key: Key,
      load: () => Promise<Reads[Key]>,
      failure: string,
    ) => {
      const seq = ++seqRef.current;
      void action.run(load, failure, {
        invalidate: false,
        onSuccess: (value) => {
          if (seqRef.current === seq) show(key, value);
        },
      });
    },
  };
}

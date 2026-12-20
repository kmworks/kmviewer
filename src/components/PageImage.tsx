import { Image, resource, Text, View } from "nsh";
import { currentBook, knownPagePath, pageSizes, recordPageLoaded } from "../store";
import { motion } from "../ui/tokens";

/** Loads one comic page through the native cache and draws it into its box. */
export function PageImage(props: {
  index: number;
  fit?: "contain" | "cover" | "fill";
  fade?: boolean;
  class?: string;
}) {
  const page = resource(
    () => {
      const book = currentBook();
      return book ? { book, index: props.index } : null;
    },
    async ({ book, index }, { signal: abort }) => {
      const cached = knownPagePath(index);
      if (cached) {
        const size = pageSizes()[index];
        return { path: cached, width: size?.width ?? 0, height: size?.height ?? 0 };
      }
      const loaded = await book.loadPage(index);
      if (!abort.aborted) {
        recordPageLoaded(index, loaded.path, loaded.width, loaded.height);
      }
      return loaded;
    },
  );

  return (
    <View class={`items-center justify-center overflow-hidden ${props.class ?? ""}`}>
      <If when={page()} else={<PagePlaceholder error={page.error() ? String(page.error()) : null} />}>
        {(loaded) => (
          <Image
            src={loaded().path}
            accessibilityLabel={`Page ${props.index + 1}`}
            fadeDuration={props.fade === false ? 0 : motion.page}
            onLoad={({ size }) => recordPageLoaded(props.index, loaded().path, size.width, size.height)}
            style={{ width: "100%", height: "100%", objectFit: props.fit ?? "contain" }}
          />
        )}
      </If>
    </View>
  );
}

function PagePlaceholder(props: { error: string | null }) {
  return (
    <View class="flex-1 items-center justify-center p-4">
      <If when={props.error}>
        <Text class="text-xs text-destructive">{props.error}</Text>
      </If>
    </View>
  );
}

import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import dale from "daleui/styles.css?url";
import style from "../ui/style.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "DaleStudy Agent" },
    ],
    links: [dale, style].map((href) => ({ rel: "stylesheet", href })),
  }),
  shellComponent: ({ children }) => (
    <html lang="ko">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  ),
});

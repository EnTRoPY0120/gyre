import type { RequestHandler } from './$types';

// Pinned: the browser refuses the file if it differs from this version.
const VIEWER_URL =
	'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.89.0/dist/browser/standalone.js';
const VIEWER_INTEGRITY = 'sha384-xe2T/vWpnA8/GyHv6E94/qAF/Ajwj9UzVI2Q5fRon0voFzu5RRIIc+3+XDsFp5zB';

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user) {
		return new Response('Authentication required', { status: 401 });
	}

	const html = `
<!DOCTYPE html>
<html>
  <head>
    <title>Gyre API Explorer</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body {
        margin: 0;
      }
    </style>
  </head>
  <body>
    <script
      id="api-reference"
      data-url="/api/docs/openapi.json"
      src="${VIEWER_URL}"
      integrity="${VIEWER_INTEGRITY}"
      crossorigin="anonymous"></script>
  </body>
</html>
`;

	return new Response(html, {
		headers: {
			'Content-Type': 'text/html'
		}
	});
};

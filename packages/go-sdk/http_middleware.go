package ashkar

import "net/http"

type HTTPMiddlewareOptions struct {
	TrustedProxies []string
	Route          func(*http.Request) string
}

func HTTPMiddleware(client *Client, options HTTPMiddlewareOptions) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
			defer func() {
				if recovered := recover(); recovered != nil {
					route := ""
					if options.Route != nil {
						route = options.Route(request)
					}
					client.CapturePanic(
						recovered,
						NewRequestContext(request, options.TrustedProxies, route),
						"net/http",
					)
					http.Error(response, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
				}
			}()
			next.ServeHTTP(response, request)
		})
	}
}

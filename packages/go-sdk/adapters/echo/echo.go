package echoashkar

import (
	"net/http"

	"github.com/CymbolTech/ashkar-sdk/packages/go-sdk"
	"github.com/labstack/echo/v4"
)

type Options struct {
	TrustedProxies []string
}

func Middleware(client *ashkar.Client, options Options) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(context echo.Context) (err error) {
			defer func() {
				if recovered := recover(); recovered != nil {
					client.CapturePanic(
						recovered,
						ashkar.NewRequestContext(context.Request(), options.TrustedProxies, context.Path()),
						"echo",
					)
					err = echo.NewHTTPError(http.StatusInternalServerError)
				}
			}()
			return next(context)
		}
	}
}

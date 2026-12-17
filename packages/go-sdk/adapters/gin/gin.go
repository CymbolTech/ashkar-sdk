package ginashkar

import (
	"net/http"

	"github.com/CymbolTech/ashkar-sdk/packages/go-sdk"
	"github.com/gin-gonic/gin"
)

type Options struct {
	TrustedProxies []string
}

func Middleware(client *ashkar.Client, options Options) gin.HandlerFunc {
	return func(context *gin.Context) {
		defer func() {
			if recovered := recover(); recovered != nil {
				client.CapturePanic(
					recovered,
					ashkar.NewRequestContext(context.Request, options.TrustedProxies, context.FullPath()),
					"gin",
				)
				context.AbortWithStatus(http.StatusInternalServerError)
			}
		}()
		context.Next()
	}
}

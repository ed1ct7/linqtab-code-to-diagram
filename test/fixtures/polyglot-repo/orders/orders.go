// Orders package importing auth.
package orders

import "github.com/acme/gamebackend/auth"

func PlaceOrder() bool { return auth.CheckSession() }

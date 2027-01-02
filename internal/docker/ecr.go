// Package docker makes Docker sign in to container registries through a rolle
// session. It gets registry passwords, edits the Docker config, and puts the
// credential helper that Docker runs on the PATH.
package docker

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/ecr"

	"github.com/nateships/rolle/internal/core"
	"github.com/nateships/rolle/internal/netcfg"
)

// ecrHost matches the private ECR hosts of every AWS partition. The domain is
// a fixed list, because Docker sends the password to the host.
var ecrHost = regexp.MustCompile(`^\d{12}\.dkr[.-]ecr(-fips)?\.([a-z0-9-]+)\.(?:amazonaws\.com|amazonaws\.com\.cn|amazonaws\.eu|on\.aws|on\.amazonwebservices\.com\.cn|sc2s\.sgov\.gov|c2s\.ic\.gov|cloud\.adc-e\.uk|csp\.hci\.ic\.gov)$`)

// Registry is a private Amazon ECR registry.
type Registry struct {
	// Host is the name in an image reference, before the first slash.
	Host   string
	Region string
	// FIPS is true when the host is a FIPS endpoint.
	FIPS bool
}

// ParseRegistry reads a registry from its host, its URL, or an image in it.
func ParseRegistry(ref string) (Registry, error) {
	host, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(ref), "https://"), "/")
	host = strings.ToLower(host)
	m := ecrHost.FindStringSubmatch(host)
	if m == nil {
		return Registry{}, fmt.Errorf("%q is not a private Amazon ECR registry, such as 123456789012.dkr.ecr.us-east-1.amazonaws.com", ref)
	}
	return Registry{Host: host, Region: m[2], FIPS: m[1] != ""}, nil
}

// Login is the user name and the password that Docker sends to a registry.
type Login struct {
	Username string
	Password string
}

// ECRLogin asks ECR in region for a login. It also returns the host of the
// registry that belongs to the account of creds. The login works for every
// registry in the region that creds can use. optFns tune the client; a test
// points it at a fake endpoint.
func ECRLogin(ctx context.Context, creds core.Credentials, region string, fips bool, optFns ...func(*ecr.Options)) (Login, string, error) {
	client := ecr.NewFromConfig(aws.Config{
		Region:      region,
		Credentials: credentials.NewStaticCredentialsProvider(creds.AccessKeyID, creds.SecretAccessKey, creds.SessionToken),
		HTTPClient:  netcfg.Client(),
	}, append([]func(*ecr.Options){func(o *ecr.Options) {
		if fips {
			o.EndpointOptions.UseFIPSEndpoint = aws.FIPSEndpointStateEnabled
		}
	}}, optFns...)...)
	out, err := client.GetAuthorizationToken(ctx, &ecr.GetAuthorizationTokenInput{})
	if err != nil {
		return Login{}, "", fmt.Errorf("ecr login: %w", err)
	}
	if len(out.AuthorizationData) == 0 {
		return Login{}, "", errors.New("ecr login: the response has no token")
	}
	data := out.AuthorizationData[0]
	raw, err := base64.StdEncoding.DecodeString(aws.ToString(data.AuthorizationToken))
	if err != nil {
		return Login{}, "", fmt.Errorf("ecr login: %w", err)
	}
	user, password, ok := strings.Cut(string(raw), ":")
	if !ok {
		return Login{}, "", errors.New("ecr login: the token is malformed")
	}
	return Login{Username: user, Password: password}, strings.TrimPrefix(aws.ToString(data.ProxyEndpoint), "https://"), nil
}

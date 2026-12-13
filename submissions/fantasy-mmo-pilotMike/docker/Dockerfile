# Linux smoke image: sendmmsg path and tick logs. Not an egress-capacity run and not M7 packaging.
#
# Publish a self-contained linux-x64 build on the host (SDK 11), then:
#   docker build --platform linux/amd64 -f docker/Dockerfile -t fpm-linux-smoke /tmp/fpm-linux-x64
#
# ReadyToRun stays off in that publish. The scoring box crossgens for its own CPU.
#   dotnet publish FantasyPilotMike/FantasyPilotMike.csproj \
#     -c Release -r linux-x64 --self-contained true \
#     -p:PublishReadyToRun=false -o /tmp/fpm-linux-x64

FROM mcr.microsoft.com/dotnet/runtime-deps:11.0
WORKDIR /app
COPY . .
ENV PORT=7200 \
    HOTSPOT_SEED=1 \
    Features__LogTickTelemetry=true
EXPOSE 7200-7215/udp
ENTRYPOINT ["./FantasyPilotMike"]

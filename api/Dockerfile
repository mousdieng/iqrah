# ─── Build: compile the Spring Boot jar ───────────────────────────────────────
FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /app

# Dependencies first, so they stay cached while only the code changes
COPY pom.xml .
RUN mvn -B -q dependency:go-offline

COPY src ./src
RUN mvn -B -q package -DskipTests

# ─── Run: small JRE image ─────────────────────────────────────────────────────
FROM eclipse-temurin:17-jre-alpine
WORKDIR /app

# Non-root user; /data holds the mounted audio (read-only) and the remote-audio cache
RUN addgroup -S spring && adduser -S spring -G spring \
    && mkdir -p /data/audio /data/audio-cache && chown -R spring:spring /data
USER spring:spring

COPY --from=build /app/target/*.jar app.jar

ENV AUDIO_BASE_PATH=/data \
    AUDIO_CACHE_DIR=/data/audio-cache \
    JAVA_OPTS="-XX:MaxRAMPercentage=75"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD wget -q -O /dev/null http://localhost:8080/api/quran/surahs || exit 1

ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]

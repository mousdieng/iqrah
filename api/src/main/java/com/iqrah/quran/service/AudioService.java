package com.iqrah.quran.service;

import com.iqrah.quran.dto.AudioType;
import com.iqrah.quran.config.RemoteAudioProperties;
import com.iqrah.quran.dto.ReciterDTO;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;
import java.util.Set;
import java.util.stream.Stream;

@Slf4j
@Service
@RequiredArgsConstructor
public class AudioService {

    private final RemoteAudioService remoteAudioService;
    private final RemoteAudioProperties remoteAudioProperties;

    @Value("${audio.base-path:#{null}}")
    private String externalAudioPath;

    public ResponseEntity<Resource> serveAudioByPath(
            AudioType type,
            String sourceName,
            int surahNumber,
            int ayaNumber
    ) {
        try {
            String relativePath = buildRelativePath(type, sourceName, surahNumber, ayaNumber);
            Resource resource = resolveAudioResource(relativePath);

            // Not stored locally: configured remote reciters are fetched (and cached) by the backend
            if ((resource == null || !resource.exists()) && type == AudioType.RECITATION) {
                resource = remoteAudioService.resolve(sourceName, surahNumber, ayaNumber);
            }

            if (resource == null || !resource.exists()) {
                log.debug("Audio file not found: {}", relativePath);
                return ResponseEntity.notFound().build();
            }

            String filename = resource.getFilename() != null ? resource.getFilename() : "audio.mp3";

            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + filename + "\"")
                    .header(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(HttpHeaders.ACCESS_CONTROL_ALLOW_METHODS, "GET, OPTIONS")
                    .header(HttpHeaders.ACCESS_CONTROL_ALLOW_HEADERS, "*")
                    .header(HttpHeaders.CACHE_CONTROL, "public, max-age=31536000")
                    .contentType(MediaType.parseMediaType("audio/mpeg"))
                    .contentLength(resource.contentLength())
                    .body(resource);
        } catch (Exception e) {
            log.error("Could not serve audio {} {}/{}", sourceName, surahNumber, ayaNumber, e);
            return ResponseEntity.internalServerError().build();
        }
    }

    private String buildRelativePath(AudioType type, String sourceName, int surahNumber, int ayaNumber) {
        return switch (type) {
            // audio/reciter/<reciter>/<surah>_<ayah>.mp3
            case RECITATION -> String.format("audio/reciter/%s/%d_%d.mp3", sourceName, surahNumber, ayaNumber);
            // audio/tafsir/<tafsir>/<surah>/<surah>_<ayah>.mp3
            case TRANSLATOR -> String.format("audio/tafsir/%s/%d/%d_%d.mp3", sourceName, surahNumber, surahNumber, ayaNumber);
        };
    }

    /**
     * Folders that may contain "audio/": the configured one (Docker volume) first,
     * then src/main/resources when the API runs from the project (development).
     */
    private List<Path> audioRoots() {
        List<Path> roots = new ArrayList<>();
        if (externalAudioPath != null && !externalAudioPath.isBlank()) roots.add(Paths.get(externalAudioPath));
        roots.add(Paths.get("src/main/resources"));
        return roots;
    }

    private Resource resolveAudioResource(String relativePath) {
        for (Path root : audioRoots()) {
            Path file = root.resolve(relativePath);
            if (Files.isRegularFile(file)) return new FileSystemResource(file);
        }
        return null;
    }

    public ResponseEntity<Resource> serveReciterAudioByPath(String reciter, int surahNumber, int ayaNumber) {
        return serveAudioByPath(AudioType.RECITATION, reciter, surahNumber, ayaNumber);
    }

    public ResponseEntity<Resource> serveTafsirAudioByPath(String tafsir, int surahNumber, int ayaNumber) {
        return serveAudioByPath(AudioType.TRANSLATOR, tafsir, surahNumber, ayaNumber);
    }

    /** Local reciters (audio folders) followed by the remote ones from the configuration */
    public List<String> getAllReciter() {
        return getReciterDetails().stream().map(ReciterDTO::getId).toList();
    }

    /** Every reciter with its display name and where its audio comes from */
    public List<ReciterDTO> getReciterDetails() {
        List<ReciterDTO> reciters = new ArrayList<>();
        List<String> local = listAudioFolders("reciter");
        for (String id : local) {
            reciters.add(new ReciterDTO(id, remoteAudioProperties.getLocalNames().getOrDefault(id, id), "local"));
        }
        if (remoteAudioProperties.isEnabled()) {
            remoteAudioProperties.getReciters().forEach((id, reciter) -> {
                if (!local.contains(id)) {
                    reciters.add(new ReciterDTO(id, reciter.getName() != null ? reciter.getName() : id, "remote"));
                }
            });
        }
        return reciters;
    }

    public List<String> getAllTranslator() {
        return listAudioFolders("tafsir");
    }

    /** Folder names under audio/<kind>/ (one per reciter or tafsir) in the audio folders */
    private List<String> listAudioFolders(String kind) {
        Set<String> names = new TreeSet<>();
        for (Path root : audioRoots()) {
            Path dir = root.resolve("audio").resolve(kind);
            if (!Files.isDirectory(dir)) continue;
            try (Stream<Path> children = Files.list(dir)) {
                children.filter(Files::isDirectory).forEach(child -> names.add(child.getFileName().toString()));
            } catch (IOException e) {
                log.warn("Could not list {}", dir, e);
            }
        }
        return new ArrayList<>(names);
    }
}

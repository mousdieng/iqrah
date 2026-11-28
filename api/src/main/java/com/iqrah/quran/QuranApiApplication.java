package com.iqrah.quran;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class QuranApiApplication {

    public static void main(String[] args) {
        SpringApplication.run(QuranApiApplication.class, args);
    }
}
